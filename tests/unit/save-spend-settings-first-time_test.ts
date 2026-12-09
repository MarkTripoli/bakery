import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { putSpendSettings } from "../../apps/server/src/modules/agents/spend-settings.ts";

const ORG = "11111111-1111-4111-8111-111111111111";

function neverSaved(expectedVersion: number | undefined) {
  const transaction = {
    query: (sql: string) => {
      if (/insert into bakery\.organization_spend_settings/.test(sql)) {
        return Promise.resolve({ rows: [{ enforceLimits: true, version: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    },
  };
  return {
    transaction,
    authority: { organizationId: ORG, subject: { principalId: "p" } },
    commandMetadata: {
      operation: "spendSettings.put",
      idempotencyKey: "key",
      target: "/v1/spend-settings",
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
    },
    requestId: "request",
    traceId: "trace",
  } as unknown as ActionContext;
}

test("the first save is accepted when it names version 0, the version of a setting never saved", async () => {
  assertEquals(
    await putSpendSettings(neverSaved(0), { enforceLimits: true }),
    { enforceLimits: true, version: 1 },
  );
});

test("the first save is accepted without a version", async () => {
  assertEquals(
    await putSpendSettings(neverSaved(undefined), { enforceLimits: true }),
    { enforceLimits: true, version: 1 },
  );
});

test("the first save is refused when it names a version other than 0", async () => {
  const error = await assertRejects(
    () => putSpendSettings(neverSaved(3), { enforceLimits: true }),
    StandardError,
  );
  assertEquals(error.code, "PRECONDITION_FAILED");
});
