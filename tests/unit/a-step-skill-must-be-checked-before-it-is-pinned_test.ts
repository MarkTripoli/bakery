import { test } from "node:test";
import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import type { WorkflowSemanticDocument } from "../../packages/contracts/src/workflow-compiler/schema.ts";
import { stepSkillSnapshot } from "../../apps/server/src/modules/work/skill-references.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const versionId = "0a1b2c3d-0000-8000-8000-000000000001";
const digest = "a".repeat(64);

const document = {
  steps: [{
    kind: "action",
    id: "plan",
    action: "rpi.plan",
    skills: [versionId],
  }],
} as unknown as WorkflowSemanticDocument;

function transactionWith(row: {
  personal: boolean;
  usable: boolean;
}): PgTransactionClient {
  return {
    query: () =>
      Promise.resolve({
        rows: [{ version_id: versionId, digest, ...row }],
      }),
  } as unknown as PgTransactionClient;
}

const authoredWithSkill = {
  steps: [{ id: "plan", uses: "rpi.plan", skills: [versionId] }],
};

test("a shared skill is pinned by its digest", async () => {
  assertEquals(
    await stepSkillSnapshot(
      transactionWith({ personal: false, usable: true }),
      "org",
      document,
      [{}],
    ),
    { plan: [{ versionId, digest }] },
  );
});

test("a personal skill is pinned only when the started workflow's own step names it", async () => {
  const transaction = transactionWith({ personal: true, usable: true });
  assertEquals(
    await stepSkillSnapshot(transaction, "org", document, [authoredWithSkill]),
    { plan: [{ versionId, digest }] },
  );
  const refused = await assertRejects(
    () => stepSkillSnapshot(transaction, "org", document, [{}]),
    StandardError,
  );
  assertEquals(refused.params?.reason, "step_skill_stopped");
});

test("an unusable skill refuses the run instead of being dropped", async () => {
  const refused = await assertRejects(
    () =>
      stepSkillSnapshot(
        transactionWith({ personal: false, usable: false }),
        "org",
        document,
        [{}],
      ),
    StandardError,
  );
  assertEquals(refused.params?.reason, "step_skill_unavailable");
});
