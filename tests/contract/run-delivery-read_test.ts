import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { DeliveryImplementedAction } from "../../packages/contracts/src/implemented-actions.ts";

const catalog = JSON.parse(
  await readFile("docs/technical-design/api-catalog.json", "utf8"),
) as { actions: Array<Record<string, unknown>> };

type OutputSchema = {
  fields: string[];
  fieldTypes: Record<string, string>;
  description: string;
  fieldDescriptions: Record<string, string>;
};

const schemas = JSON.parse(
  await readFile("docs/technical-design/transport-schemas.json", "utf8"),
) as { outputs: Record<string, OutputSchema> };

const RUN_ID = "8f8b5e43-2c2f-4b4a-9a43-5d6f3c1b2a10";
const HEAD = "a".repeat(40);

const trace = {
  runId: RUN_ID,
  issue: {
    id: "0b6c3c8e-7a1d-4f1e-8d2a-3c4b5a6d7e8f",
    key: "acme/widgets#7",
    url: "https://github.com/acme/widgets/issues/7",
    state: "open",
  },
  run: {
    id: RUN_ID,
    taskId: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
    status: "running",
  },
  candidate: {
    headSha: HEAD,
    baseSha: "b".repeat(40),
    policyDigest: "c".repeat(64),
  },
  checks: [{
    checkId: "unit",
    kind: "command",
    mode: "require",
    status: "stale",
    blocking: true,
    checkRunId: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a",
  }],
  review: {
    cycleId: "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b",
    status: "approved",
    findingCount: 2,
    blockingFindings: 0,
    accepted: false,
  },
  repairs: { tries: 1, remaining: 2, exhausted: false },
  mergeBlocked: true,
  missingEvidence: ["checks_blocked"],
  pullRequest: {
    id: "4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c",
    url: "https://github.com/acme/widgets/pull/12",
    providerNumber: 12,
  },
  merge: { state: "unknown", mergedSha: null, attemptId: null },
  deployment: {
    id: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
    environment: "staging",
    revision: HEAD,
    status: "unknown",
    health: "unknown",
    rollback: { available: false, failed: false, previousRevision: null },
  },
  pendingApproval: null,
  allowedActions: ["reconcile_merge"],
};

test("runDelivery.get reads one run's whole delivery trace with the checks.list permission", () => {
  const entry = catalog.actions.find((action) =>
    action.action === "runDelivery.get"
  );
  assert(entry, "runDelivery.get missing from the catalog");
  const checks = catalog.actions.find((action) =>
    action.action === "checks.list"
  )!;
  assertEquals(entry.method, "GET");
  assertEquals(entry.path, "/v1/runs/{id}/delivery");
  assertEquals(entry.input, "IdPath");
  assertEquals(entry.output, "RunDelivery");
  assertEquals(entry.idempotency, "read");
  assertEquals(entry.permission, checks.permission);
  assertEquals(entry.access, checks.access);
  assertEquals(entry.organizationContext, checks.organizationContext);
  assertEquals(DeliveryImplementedAction.RunDeliveryGet, "runDelivery.get");
});

test("a RunDelivery parses a full trace and keeps merge and deployment unknown", () => {
  const parsed = contractSchemas.RunDelivery.parse(trace) as typeof trace;
  assertEquals(parsed.merge.state, "unknown");
  assertEquals(parsed.deployment.status, "unknown");
  assertEquals(parsed.checks[0].status, "stale");
  const bare = contractSchemas.RunDelivery.parse({
    ...trace,
    issue: null,
    candidate: null,
    checks: [],
    review: null,
    pullRequest: null,
    merge: { state: "none", mergedSha: null, attemptId: null },
    deployment: null,
    allowedActions: [],
  }) as { merge: { state: string } };
  assertEquals(bare.merge.state, "none");
});

test("a RunDelivery refuses states the trace does not define", () => {
  assertThrows(() =>
    contractSchemas.RunDelivery.parse({
      ...trace,
      merge: { ...trace.merge, state: "open" },
    })
  );
  assertThrows(() =>
    contractSchemas.RunDelivery.parse({
      ...trace,
      checks: [{ ...trace.checks[0], status: "missing" }],
    })
  );
  assertThrows(() =>
    contractSchemas.RunDelivery.parse({
      ...trace,
      allowedActions: ["force_merge"],
    })
  );
});

test("every RunDelivery schema and field carries a meaningful description", () => {
  const names = Object.keys(schemas.outputs).filter((name) =>
    name === "RunDelivery" || name.startsWith("RunDelivery")
  );
  assert(names.length >= 10, names.join(","));
  for (const name of names) {
    const schema = schemas.outputs[name];
    assert(schema.description.length > 40, `${name} description`);
    for (const field of schema.fields) {
      assert(
        (schema.fieldDescriptions[field] ?? "").length > 20,
        `${name}.${field} description`,
      );
    }
  }
});
