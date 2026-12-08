import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { deliverTemplateDefinition } from "../../packages/contracts/src/deliver-templates.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { loopItemOf } from "../../apps/server/src/modules/delivery/plan-run-view.ts";
import { latestRepairOfItem } from "../../apps/server/src/modules/delivery/repair-disputes.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";

const REPAIR = "fix_the_review_findings";

const transactionReading = (rows: readonly unknown[]) =>
  ({
    query: () => Promise.resolve({ rows }),
  }) as unknown as PgTransactionClient;

test("only the latest repair of the reviewed item answers for a dispute (#429)", async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition("deliver-oneshot"),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  if (!result.ok) throw new Error("TEMPLATE_INVALID");
  const snapshot = { runtime: { document: result.document } };
  const rows = [
    {
      step_key: `phases@2.fix@1.${REPAIR}`,
      artifact_id: "other-item",
      fingerprints: ["f"],
    },
    {
      step_key: `phases@1.fix@2.${REPAIR}`,
      artifact_id: "latest",
      fingerprints: [],
    },
    {
      step_key: `phases@1.fix@1.${REPAIR}`,
      artifact_id: "earlier",
      fingerprints: ["f"],
    },
  ];
  const item = loopItemOf(snapshot, rows[2].step_key);
  assertEquals(
    await latestRepairOfItem(transactionReading(rows), {
      organizationId: "organization",
      runId: "run",
      snapshot,
      item,
    }),
    { disputedFingerprints: [], fixReportArtifactId: "latest" },
  );
});
