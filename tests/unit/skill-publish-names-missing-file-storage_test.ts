import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { createBakeryApiClient } from "../../apps/web/src/api/client.ts";
import { draftFailure } from "../../apps/web/src/pages/library/skill-draft-state.ts";

const unavailable = (reason?: string) => ({
  type: "https://bakery.example/problems/dependency-unavailable",
  title: "Dependency unavailable",
  status: 503,
  detail: "A dependency is unavailable.",
  code: "DEPENDENCY_UNAVAILABLE",
  requestId: "00000000-0000-4000-8000-000000000124",
  traceId: "00000000-0000-4000-8000-000000000125",
  retryable: true,
  ...(reason === undefined ? {} : { reason }),
});

async function publishRefusedWith(reason?: string) {
  const client = createBakeryApiClient({
    baseUrl: "https://bakery.example",
    fetchImpl: (() =>
      Promise.resolve(
        Response.json(unavailable(reason), {
          status: 503,
          headers: { "content-type": "application/problem+json" },
        }),
      )) as typeof fetch,
  });
  const result = await client.publishSkillDraft({
    organizationId: "00000000-0000-4000-8000-000000000001",
    id: "00000000-0000-4000-8000-000000000002",
    version: 1,
    idempotencyKey: "00000000-0000-4000-8000-000000000003",
  });
  if (result.ok) throw new Error("publish should be refused");
  return draftFailure(result.error);
}

test("a publish refused for missing skill file storage names that reason", async () => {
  assertEquals(
    await publishRefusedWith("skill_file_storage_unconfigured"),
    "storageUnconfigured",
  );
});

test("any other unavailable publish keeps the try-again failure", async () => {
  assertEquals(await publishRefusedWith(), "failed");
  assertEquals(await publishRefusedWith("draft_worker_pool_busy"), "failed");
});
