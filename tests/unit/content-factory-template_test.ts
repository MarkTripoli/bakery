import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { JsonValue } from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import {
  type ActionDispatch,
  pinWorkflowRuntime,
} from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  nextPlanStep,
  planRuntimeFromSnapshot,
  type PlanStepRow,
} from "../../apps/server/src/modules/workflow-adapter/plan-state.ts";
import { CONTENT_FACTORY_DEFINITION } from "../../packages/contracts/src/content-factory-template.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import { workflowActionBinding } from "../../packages/persistence/src/action-admission.ts";
import {
  FIXED_CODING_DEFINITION,
  workflowPresetById,
} from "../../packages/contracts/src/workflow-presets.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import { deriveRunWorkspaceRequirement } from "../../apps/server/src/modules/work/run-steps.ts";

test("the content factory preset's digest is the digest of its definition (#442)", async () => {
  const preset = workflowPresetById("content-factory");
  assert(preset);
  assertEquals(
    preset.digest,
    await sha256Hex(canonicalJson(CONTENT_FACTORY_DEFINITION)),
  );
});

const compile = async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    CONTENT_FACTORY_DEFINITION,
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return result;
};

const actionsOf = (): string[] =>
  (CONTENT_FACTORY_DEFINITION.steps as readonly { uses: string }[]).map((
    step,
  ) => step.uses);

test("each content factory step after the brief says what it does (#442)", () => {
  assertEquals(
    (CONTENT_FACTORY_DEFINITION.steps as readonly { name?: string }[]).map((
      step,
    ) => step.name),
    [
      undefined,
      "Write the draft",
      "Review the draft",
      "Revise the draft",
      "Approve the draft",
      "Publish a document",
    ],
  );
});

test("the content factory compiles in the published grammar (#442)", async () => {
  const compiled = await compile();
  assertEquals(typeof compiled.digest, "string");
});

test("the content factory needs no repository, unlike fixed-coding (#442, O23)", () => {
  assertEquals(
    deriveRunWorkspaceRequirement(CONTENT_FACTORY_DEFINITION).required,
    false,
  );
  assertEquals(
    deriveRunWorkspaceRequirement(FIXED_CODING_DEFINITION).required,
    true,
  );
});

test("the content factory uses only actions a run can admit (#442)", () => {
  assertEquals(actionsOf(), [
    "task.brief",
    "agent.freeform",
    "agent.freeform",
    "agent.freeform",
    "human.approval",
    "artifact.publish",
  ]);
  for (const action of new Set(actionsOf())) {
    workflowActionBinding(action);
  }
});

test("publish receives the revised draft, and the revise step reads the draft and the review (#442)", async () => {
  const { document } = await compile();
  const draft = {
    artifactId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
    sha256: "a".repeat(64),
  };
  const review = {
    artifactId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
    sha256: "c".repeat(64),
  };
  const revised = {
    artifactId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
    sha256: "d".repeat(64),
  };
  let reviseInputs: unknown;
  const outputs: Record<string, JsonValue> = {
    brief: {
      artifact: {
        artifactId: crypto.randomUUID(),
        versionId: crypto.randomUUID(),
        sha256: "b".repeat(64),
      },
    },
    draft: {
      sessionId: crypto.randomUUID(),
      status: "completed",
      artifacts: [draft],
    },
    review: {
      sessionId: crypto.randomUUID(),
      status: "completed",
      artifacts: [review],
    },
    revise: {
      sessionId: crypto.randomUUID(),
      status: "completed",
      artifacts: [revised],
    },
    approve: {
      decision: "approve",
      decidedBy: crypto.randomUUID(),
      decidedAt: "2026-12-02T00:00:00.000Z",
      approvalId: crypto.randomUUID(),
    },
  };
  const runtime = await planRuntimeFromSnapshot(
    JSON.parse(
      JSON.stringify({
        schemaVersion: 1,
        inputs: {},
        runtime: { pin: await pinWorkflowRuntime(document), document },
      }),
    ),
  );
  assert(runtime !== null);
  const rows: PlanStepRow[] = [];
  const brief = {
    title: "Release note",
    description: "A short post.",
    taskType: "maintenance",
  };
  let publishInput: unknown;
  for (let guard = 0; guard < 10 && publishInput === undefined; guard += 1) {
    const next = nextPlanStep(runtime, {
      inputs: { brief },
      task: {},
      rows: JSON.parse(JSON.stringify(rows)),
    });
    assert(next.kind === "dispatch");
    const key = next.step.key;
    if (key === "revise") {
      reviseInputs = (next.step as ActionDispatch).inputs;
    }
    if (key === "publish") {
      publishInput = (next.step as ActionDispatch).input;
      break;
    }
    rows.push({
      stepKey: key,
      iteration: 0,
      status: "completed",
      output: outputs[key] ?? null,
    });
  }
  const parsed = contractSchemas.ArtifactPublishInput.safeParse(publishInput);
  assert(parsed.success, JSON.stringify(publishInput));
  assertEquals<unknown>(parsed.data.artifact, revised);
  const handed = JSON.stringify(reviseInputs);
  assert(handed.includes(draft.versionId), handed);
  assert(handed.includes(review.versionId), handed);
});
