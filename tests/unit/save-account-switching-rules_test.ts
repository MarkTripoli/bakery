import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import type { AccountSwitchingRule } from "../../packages/contracts/src/behaviour-rules.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  getAccountSwitchingRules,
  putAccountSwitchingRules,
} from "../../apps/server/src/modules/agents/account-switching-rules.ts";

const ORG = "11111111-1111-4111-8111-111111111111";

const bugSwitches: AccountSwitchingRule = {
  id: "22222222-2222-4222-8222-222222222222",
  behaviour: "accountSwitching",
  scope: { level: "pipeline", pipeline: "bug" },
  when: ["usage_limit_reached"],
  switchAccount: true,
  switchTo: ["organization_api_key"],
  locked: false,
};

type Stored = { rules: unknown; version: number } | null;

function organization(stored: Stored, expectedVersion?: number) {
  const writes: unknown[][] = [];
  const audits: unknown[][] = [];
  const transaction = {
    query: (sql: string, values: unknown[] = []) => {
      if (
        /insert into bakery\.organization_account_switching_rules/.test(sql)
      ) {
        writes.push(values);
        if (stored !== null && values[2] !== stored.version) {
          return Promise.resolve({ rows: [] });
        }
        return Promise.resolve({
          rows: [{ version: (stored?.version ?? 0) + 1 }],
        });
      }
      if (/audit/.test(sql)) {
        audits.push(values);
        return Promise.resolve({ rows: [] });
      }
      if (/from bakery\.organization_account_switching_rules/.test(sql)) {
        return Promise.resolve({ rows: stored === null ? [] : [stored] });
      }
      return Promise.resolve({ rows: [] });
    },
  };
  const context = {
    transaction,
    authority: { organizationId: ORG, subject: { principalId: "p" } },
    commandMetadata: {
      operation: "accountSwitchingRules.put",
      idempotencyKey: "key",
      target: "/v1/account-switching-rules",
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
    },
    requestId: "request",
    traceId: "trace",
  } as unknown as ActionContext;
  return { context, writes, audits };
}

test("an organization that never saved rules has none, so Bakery never switches accounts", async () => {
  const { context } = organization(null);
  assertEquals(await getAccountSwitchingRules(context), {
    rules: [],
    version: 0,
  });
});

test("the stored rules come back as they were saved", async () => {
  const { context } = organization({ rules: [bugSwitches], version: 3 });
  assertEquals(await getAccountSwitchingRules(context), {
    rules: [bugSwitches],
    version: 3,
  });
});

test("the first save needs no version and stores the rules", async () => {
  const { context, writes } = organization(null);
  assertEquals(
    await putAccountSwitchingRules(context, { rules: [bugSwitches] }),
    { rules: [bugSwitches], version: 1 },
  );
  assertEquals(JSON.parse(String(writes[0]?.[1])), [bugSwitches]);
});

test("a later save without If-Match is refused", async () => {
  const { context, writes } = organization({ rules: [], version: 2 });
  const error = await assertRejects(
    () => putAccountSwitchingRules(context, { rules: [bugSwitches] }),
    StandardError,
  );
  assertEquals(error.code, "PRECONDITION_REQUIRED");
  assertEquals(writes, []);
});

test("a save that names a stale version is refused", async () => {
  const { context, writes } = organization({ rules: [], version: 2 }, 1);
  const error = await assertRejects(
    () => putAccountSwitchingRules(context, { rules: [bugSwitches] }),
    StandardError,
  );
  assertEquals(error.code, "PRECONDITION_FAILED");
  assertEquals(writes, []);
});

test("a save with the current version replaces the rules", async () => {
  const { context } = organization({ rules: [bugSwitches], version: 2 }, 2);
  assertEquals(await putAccountSwitchingRules(context, { rules: [] }), {
    rules: [],
    version: 3,
  });
});

test("two rules with the same id are refused at the second one and nothing is written", async () => {
  const { context, writes } = organization(null);
  const error = await assertRejects(
    () =>
      putAccountSwitchingRules(context, { rules: [bugSwitches, bugSwitches] }),
    StandardError,
  );
  assertEquals(error.code, "UNPROCESSABLE");
  assertEquals(writes, []);
});

test("the wire schema refuses a lock on a pipeline rule and a switch that names no account", () => {
  const locked = { ...bugSwitches, locked: true };
  const nowhere = { ...bugSwitches, switchTo: [] };
  assertEquals(
    contractSchemas.AccountSwitchingRulesPut.safeParse({ rules: [locked] })
      .success,
    false,
  );
  assertEquals(
    contractSchemas.AccountSwitchingRulesPut.safeParse({ rules: [nowhere] })
      .success,
    false,
  );
  assertEquals(
    contractSchemas.AccountSwitchingRulesPut.safeParse({
      rules: [bugSwitches],
    }).success,
    true,
  );
});
