import { test } from "node:test";
import { assertEquals, assertStringIncludes } from "../helpers/assert.ts";
import type { PgTransactionClient } from "../../packages/persistence/src/postgres.ts";
import {
  HOLDS_BAKERY_SIGN_IN_SQL,
  type JobKeyScope,
  permittedAccountPlacement,
} from "../../packages/persistence/src/model-key-coverage.ts";

const ORG = "0b1c2d3e-0000-4000-8000-000000000001";
const HOST = "0b1c2d3e-0000-4000-8000-000000000002";
const STARTER = "0b1c2d3e-0000-4000-8000-000000000003";
const LOWER = "0b1c2d3e-0000-4000-8000-00000000000a";
const HIGHER = "0b1c2d3e-0000-4000-8000-00000000000b";

const JOB: JobKeyScope = {
  harness: "claude_code",
  provider: "anthropic",
  billingRoute: "subscription",
  applicationId: null,
  requestedBy: STARTER,
  requesterActive: true,
};

type Placement = { id: string; permitted: boolean };

function machine(
  placements: readonly Placement[],
  linkedBy: string | null = STARTER,
) {
  const asked: { sql: string; values: unknown[] }[] = [];
  const transaction = {
    query: (sql: string, values: unknown[]) => {
      asked.push({ sql, values });
      if (sql.includes("bakery.worker_enrollments")) {
        return Promise.resolve({
          rows: linkedBy === null ? [] : [{ principalId: linkedBy }],
        });
      }
      const ordered = [...placements].sort((a, b) =>
        Number(b.permitted) - Number(a.permitted) || a.id.localeCompare(b.id)
      );
      return Promise.resolve({ rows: ordered.slice(0, 1) });
    },
  } as unknown as PgTransactionClient;
  return { transaction, asked };
}

test("with several placements the lowest id wins until a per-person default exists", async () => {
  const { transaction, asked } = machine([
    { id: HIGHER, permitted: true },
    { id: LOWER, permitted: true },
  ]);
  assertEquals(await permittedAccountPlacement(transaction, ORG, HOST, JOB), {
    ok: true,
    placementId: LOWER,
  });
  assertStringIncludes(
    asked[0]!.sql,
    "order by permitted desc, binding.id asc",
  );
  assertStringIncludes(asked[0]!.sql, HOLDS_BAKERY_SIGN_IN_SQL);
  assertEquals(asked[0]!.values.slice(0, 3), [ORG, HOST, "harness.claude"]);
  assertEquals(asked[0]!.values[4], STARTER);
});

test("a starter with no permitted placement on a machine that has placements gets no_permitted_account", async () => {
  const refused = { ok: false, reason: "no_permitted_account" } as const;
  assertEquals(
    await permittedAccountPlacement(
      machine([{ id: LOWER, permitted: false }]).transaction,
      ORG,
      HOST,
      JOB,
    ),
    refused,
  );
  assertEquals(
    await permittedAccountPlacement(
      machine([{ id: LOWER, permitted: true }]).transaction,
      ORG,
      HOST,
      { ...JOB, requesterActive: false },
    ),
    refused,
  );
});

test("a machine with no placements lets only its active owner use its own sign-in", async () => {
  const refused = { ok: false, reason: "no_permitted_account" } as const;
  for (
    const [linkedBy, job] of [
      [HIGHER, JOB],
      [null, JOB],
      [STARTER, { ...JOB, requesterActive: false }],
    ] as const
  ) {
    assertEquals(
      await permittedAccountPlacement(
        machine([], linkedBy).transaction,
        ORG,
        HOST,
        job,
      ),
      refused,
    );
  }
});

test("its owner, an api-paid job or a job with no coding agent needs no placement", async () => {
  const none = { ok: true, placementId: null } as const;
  assertEquals(
    await permittedAccountPlacement(machine([]).transaction, ORG, HOST, JOB),
    none,
  );
  const unasked = machine([{ id: LOWER, permitted: false }]);
  assertEquals(
    await permittedAccountPlacement(unasked.transaction, ORG, HOST, {
      ...JOB,
      billingRoute: "api",
    }),
    none,
  );
  assertEquals(
    await permittedAccountPlacement(unasked.transaction, ORG, HOST, {
      ...JOB,
      harness: null,
    }),
    none,
  );
  assertEquals(
    await permittedAccountPlacement(unasked.transaction, ORG, HOST, null),
    none,
  );
  assertEquals(unasked.asked, []);
});

test("a job with no billing policy follows the subscription account rules", async () => {
  assertEquals(
    await permittedAccountPlacement(
      machine([{ id: LOWER, permitted: false }]).transaction,
      ORG,
      HOST,
      { ...JOB, billingRoute: null },
    ),
    { ok: false, reason: "no_permitted_account" },
  );
});
