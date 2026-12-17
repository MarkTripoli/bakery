import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  createLabelRule,
  createLabelRulesListHandler,
  updateLabelRule,
} from "../../apps/server/src/modules/agents/label-rules.ts";

const ORG = "11111111-1111-4111-8111-111111111111";
const PRINCIPAL = "33333333-3333-4333-8333-333333333333";
const RULE = "22222222-2222-4222-8222-222222222222";
const SECRET = "label-rules-test-secret-at-least-32-bytes";

const storedRow = {
  id: RULE,
  name: "priority:high",
  description: "Moves the item to the top of its queue.",
  behaviours: [{ kind: "priority", rank: "top" }],
  trusted_actors: [],
  enabled: true,
  created_at: "2026-12-16T00:00:00.000Z",
  updated_at: "2026-12-16T00:00:00.000Z",
  version: 1,
};

function workspace(
  answer: (sql: string, values: unknown[]) => unknown[],
  options: Readonly<
    { expectedVersion?: number; params?: Record<string, string> }
  > = {},
) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[] = []) => {
      calls.push({ sql, values });
      return Promise.resolve({
        rows: /audit/.test(sql) ? [] : answer(sql, values),
      });
    },
  };
  const context = {
    transaction,
    params: options.params ?? {},
    authority: { organizationId: ORG, subject: { principalId: PRINCIPAL } },
    commandMetadata: {
      operation: "labelRules.update",
      idempotencyKey: "key",
      target: "/v1/label-rules",
      ...(options.expectedVersion === undefined
        ? {}
        : { expectedVersion: options.expectedVersion }),
    },
    requestId: "request",
    traceId: "trace",
  } as unknown as ActionContext;
  return { context, calls };
}

test("creating a rule stores the name matched without case and audits it", async () => {
  const { context, calls } = workspace(() => [storedRow]);
  const created = await createLabelRule(context, {
    name: " Priority:High ",
    description: "Moves the item to the top of its queue.",
    behaviours: [{ kind: "priority", rank: "top" }],
  });
  assertEquals(created.behaviours, [{ kind: "priority", rank: "top" }]);
  assertEquals(created.trustedActors, []);
  const insert = calls.find(({ sql }) =>
    /insert into bakery\.label_rules/.test(sql)
  );
  assertEquals(insert?.values.slice(2, 4), ["Priority:High", "priority:high"]);
  assertEquals(calls.some(({ sql }) => /audit/.test(sql)), true);
});

test("a second rule for the same label answers a conflict", async () => {
  const { context } = workspace(() => {
    throw Object.assign(new Error("duplicate"), { code: "23505" });
  });
  const error = await assertRejects(
    () =>
      createLabelRule(context, {
        name: "priority:high",
        description: "Again.",
        behaviours: [{ kind: "priority", rank: "top" }],
      }),
    StandardError,
  );
  assertEquals(error.code, "STATE_CONFLICT");
});

test("disabling a rule needs If-Match", async () => {
  const { context, calls } = workspace(() => [storedRow], {
    params: { id: RULE },
  });
  const error = await assertRejects(
    () => updateLabelRule(context, { enabled: false }),
    StandardError,
  );
  assertEquals(error.code, "PRECONDITION_REQUIRED");
  assertEquals(calls, []);
});

test("disabling a rule with the current version keeps everything else", async () => {
  const { context, calls } = workspace(
    () => [{ ...storedRow, enabled: false, version: 2 }],
    { expectedVersion: 1, params: { id: RULE } },
  );
  const updated = await updateLabelRule(context, { enabled: false });
  assertEquals([updated.enabled, updated.version], [false, 2]);
  assertEquals(calls[0]?.values, [
    ORG,
    RULE,
    1,
    null,
    null,
    null,
    null,
    null,
    false,
  ]);
});

test("a stale version is refused and an unknown rule is not found", async () => {
  const stale = workspace(
    (sql) => /^select 1/.test(sql) ? [{}] : [],
    { expectedVersion: 1, params: { id: RULE } },
  );
  const staleError = await assertRejects(
    () => updateLabelRule(stale.context, { enabled: false }),
    StandardError,
  );
  assertEquals(staleError.code, "PRECONDITION_FAILED");
  const missing = workspace(() => [], {
    expectedVersion: 1,
    params: { id: RULE },
  });
  const missingError = await assertRejects(
    () => updateLabelRule(missing.context, { enabled: false }),
    StandardError,
  );
  assertEquals(missingError.code, "RESOURCE_NOT_FOUND");
});

test("the list pages by cursor and the cursor carries the next page", async () => {
  const second = {
    ...storedRow,
    id: "44444444-4444-4444-8444-444444444444",
    name: "deploy",
  };
  const pages: unknown[][] = [];
  const { context } = workspace((_sql, values) => {
    pages.push(values);
    return values[1] === null
      ? [
        { ...storedRow, cursor_created_at: "2026-12-16T00:00:01.000000Z" },
        { ...second, cursor_created_at: "2026-12-16T00:00:00.000000Z" },
      ]
      : [{ ...second, cursor_created_at: "2026-12-16T00:00:00.000000Z" }];
  });
  const list = createLabelRulesListHandler(SECRET);
  const first = await list(context, { limit: 1 });
  assertEquals(first.items.map(({ id }) => id), [RULE]);
  assertEquals(typeof first.nextCursor, "string");
  const next = await list(context, {
    limit: 1,
    cursor: first.nextCursor ?? undefined,
  });
  assertEquals(next.items.map(({ id }) => id), [second.id]);
  assertEquals(next.nextCursor, null);
  assertEquals(pages[1]?.slice(1, 3), ["2026-12-16T00:00:01.000000Z", RULE]);
});

test("the wire schemas refuse a rule with no behaviour and accept a full one", () => {
  const body = {
    name: "ready-to-merge",
    description: "Merges only with this label.",
    behaviours: [{ kind: "mergeGate" }],
    trustedActors: ["maintainer"],
  };
  assertEquals(contractSchemas.LabelRuleCreate.safeParse(body).success, true);
  assertEquals(
    contractSchemas.LabelRuleCreate.safeParse({ ...body, behaviours: [] })
      .success,
    false,
  );
  assertEquals(
    contractSchemas.LabelRuleUpdate.safeParse({
      behaviours: [{ kind: "close" }],
    }).success,
    false,
  );
});
