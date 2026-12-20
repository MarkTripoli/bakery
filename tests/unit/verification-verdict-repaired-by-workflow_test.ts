import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { verdictRepairedByWorkflow } from "../../apps/server/src/modules/review-loop/limits.ts";
import { compileWorkflowDocument } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import {
  DELIVER_TEMPLATE_IDS,
  deliverTemplateDefinition,
} from "../../packages/contracts/src/deliver-templates.ts";
import { UNVERIFIED_STOP_SENTENCE } from "../../packages/contracts/src/review-evidence.ts";

async function semantic(id: (typeof DELIVER_TEMPLATE_IDS)[number]) {
  const result = await compileWorkflowDocument(deliverTemplateDefinition(id));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

test("every Deliver template repairs a verification that asks for changes instead of stopping on it (#2111)", async () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const document = await semantic(id);
    assertEquals(verdictRepairedByWorkflow(document, "verification"), true, id);
    assertEquals(
      verdictRepairedByWorkflow(document, "verification_fix@2.verify_the_fix"),
      true,
      id,
    );
    assertEquals(
      verdictRepairedByWorkflow(document, "pr_description"),
      false,
      id,
    );
  }
});

test("the run that used every verification fix try ends saying so (#2111)", () => {
  assertEquals(UNVERIFIED_STOP_SENTENCE.includes("after every fix try"), true);
});
