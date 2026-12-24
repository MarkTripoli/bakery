import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import {
  DELIVER_TEMPLATE_AUDIT_GAPS,
  DELIVER_TEMPLATE_IDS,
  deliverTemplateDefinition,
  type DeliverTemplateId,
  FIX_LOOP_ALLOWED_TRIES,
  FIX_LOOP_MAX_TRIES,
  ATTACHED_REFERENCES_RULE,
  FOLLOW_WHOLE_DESCRIPTION_RULE,
} from "../../packages/contracts/src/deliver-templates.ts";
import {
  artifactKindDefinitionDefects,
  BUILT_IN_ARTIFACT_KINDS,
  isWriterPrivateKind,
} from "../../packages/contracts/src/artifact-kinds.ts";
import { registeredWorkerActionInputSchema } from "../../packages/contracts/src/contracts.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";
import { FROM_DECISION_STOP_OUTCOME } from "../../packages/contracts/src/human-approval.ts";
import {
  isDeliverStopSentence,
  UNVERIFIED_STOP_SENTENCE,
} from "../../packages/contracts/src/review-evidence.ts";
import { VIDEO_FACTORY_STORYBOARD_KIND } from "../../packages/contracts/src/video-factory-template.ts";
import { OUTPUT_SLOT_KIND } from "../../packages/contracts/src/workflow-compiler/schema.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  type ActionDispatch,
  type JsonValue,
  nextStepWithLoopBounds,
} from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import {
  completed,
  type Dispatch,
  drive,
  REPO_ID,
  type Script,
} from "../helpers/workflow-interpreter.ts";

const compile = async (document: unknown) => {
  const { result } = await compileWorkflowDocumentDetailed(document, {
    catalog: defaultWorkflowCompilerCatalog(),
  });
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return result;
};

function actionsOf(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) actionsOf(item, found);
  } else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.uses === "string") found.push(record.uses);
    for (const child of Object.values(record)) actionsOf(child, found);
  }
  return found;
}

const keysOf = (value: unknown, found = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, found));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      keysOf(v, found);
    }
  }
  return found;
};

test("each Deliver template compiles in the published grammar with its own digest (#429)", async () => {
  const digests = new Set<string>();
  for (const id of DELIVER_TEMPLATE_IDS) {
    const compiled = await compile(deliverTemplateDefinition(id));
    digests.add(compiled.digest);
  }
  assertEquals(digests.size, 4);
});

function stepsOf(value: unknown, found: Record<string, unknown>[] = []) {
  if (Array.isArray(value)) {
    for (const item of value) stepsOf(item, found);
  } else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.id === "string" && typeof record.uses === "string") {
      found.push(record);
    }
    for (const child of Object.values(record)) stepsOf(child, found);
  }
  return found;
}

test("the verifier carries the run's base commit and only steps that verify do (#2030)", () => {
  let seen = 0;
  for (const id of DELIVER_TEMPLATE_IDS) {
    for (const step of stepsOf(deliverTemplateDefinition(id))) {
      if (step.uses !== "agent.freeform") continue;
      const withBlock = step.with as Record<string, unknown>;
      if (step.id === "verification" || step.id === "verify_the_fix") {
        seen++;
        assertEquals(withBlock.baseRevision, "$delivery.baseSha", id);
        assertEquals(withBlock.revision, "$delivery.headSha", id);
        assert(
          (withBlock.prompt as string).includes(
            "flag only comments and code that this diff adds",
          ),
          id,
        );
      } else {
        assertEquals(withBlock.baseRevision, undefined, `${id}:${step.id}`);
      }
    }
  }
  assert(seen > 0);
});

test("plan, research and outline steps read the task repository at the base commit (#2016)", () => {
  const reading = new Set(["plan", "research", "outline"]);
  let seen = 0;
  for (const id of DELIVER_TEMPLATE_IDS) {
    for (const step of stepsOf(deliverTemplateDefinition(id))) {
      if (step.uses !== "agent.freeform" || !reading.has(step.id as string)) {
        continue;
      }
      seen++;
      const given = step.with as Record<string, unknown>;
      assertEquals(
        given.repositoryId,
        "$input.repositoryId",
        `${id}/${step.id}`,
      );
      assertEquals(given.revision, undefined, `${id}/${step.id}`);
      assert(
        String(given.prompt).includes("not readable"),
        `${id}/${step.id} prompt`,
      );
    }
  }
  assert(seen >= 6, `expected at least six reading steps, saw ${seen}`);
});

test("a pasted copy of a template is the same workflow: same semantic digest (#429)", async () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const original = await compile(deliverTemplateDefinition(id));
    const pasted = await compile(
      JSON.parse(JSON.stringify(deliverTemplateDefinition(id))),
    );
    assertEquals(pasted.digest, original.digest, id);
    assertEquals(
      (await compile(deliverTemplateDefinition(id))).digest,
      original.digest,
    );
  }
});

test("the template audit: only public primitives, no private engine path (#429, 5.7)", () => {
  const PUBLIC = new Set([
    "task.brief",
    "agent.freeform",
    "human.approval",
    "harness.implement",
    "harness.repair",
    "quality.check",
    "review.independent",
    "workflow.stop",
    "delivery.merge_target",
    "delivery.push_run_branch",
    "delivery.open_pull_request",
  ]);
  for (const id of DELIVER_TEMPLATE_IDS) {
    const definition = deliverTemplateDefinition(id);
    for (const action of actionsOf(definition)) {
      assert(PUBLIC.has(action), `${id} uses ${action}`);
      assert(!action.startsWith("rpi."), `${id} uses a registry-only action`);
    }
    const keys = keysOf(definition);
    for (const unknown of ["call", "artifactKinds", "checkpoint"]) {
      assert(!keys.has(unknown), `${id} uses ${unknown}`);
    }
  }
});

function stopsOf(
  value: unknown,
  found: Record<string, string>[] = [],
): Record<string, string>[] {
  if (Array.isArray(value)) {
    for (const item of value) stopsOf(item, found);
  } else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.uses === "workflow.stop") {
      found.push(record.with as Record<string, string>);
    }
    for (const child of Object.values(record)) stopsOf(child, found);
  }
  return found;
}

test("every stop a template makes short of done is one Bakery announces (#429)", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const silent = stopsOf(deliverTemplateDefinition(id))
      .filter((stop) =>
        stop.outcome !== "done" &&
        stop.outcome !== FROM_DECISION_STOP_OUTCOME &&
        !isDeliverStopSentence(stop.reason)
      );
    assertEquals(silent, [], id);
  }
});

test("the variants differ only in their planning prefix and share the build and finish tail (#429)", () => {
  const tailOf = (id: DeliverTemplateId) => {
    const steps = deliverTemplateDefinition(id).steps as readonly {
      id: string;
    }[];
    return steps.slice(steps.findIndex((s) => s.id === "build"));
  };
  const actionsAfterBuild = (id: DeliverTemplateId) =>
    actionsOf(tailOf(id)).join(",");
  const first = actionsAfterBuild(DELIVER_TEMPLATE_IDS[0]);
  for (const id of DELIVER_TEMPLATE_IDS) {
    assertEquals(actionsAfterBuild(id), first, id);
    const repair = tailOf(id).find((s) => s.id === "repair");
    assertEquals(
      JSON.stringify(repair),
      JSON.stringify(
        tailOf(DELIVER_TEMPLATE_IDS[0]).find((s) => s.id === "repair"),
      ),
      id,
    );
  }
  const prefixIds = DELIVER_TEMPLATE_IDS.map((id) =>
    (deliverTemplateDefinition(id).steps as readonly { id: string }[])
      .map((s) => s.id).join(",")
  );
  assertEquals(new Set(prefixIds).size, 4);
});

test("every sign-off is a branch on gates: plan, so the steps after it run whichever arm is taken (#429)", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const steps = deliverTemplateDefinition(id).steps as readonly Record<
      string,
      unknown
    >[];
    const branches = steps.filter((step) =>
      step.branch !== undefined && String(step.id).endsWith("_signoff")
    );
    assert(branches.length >= 1, id);
    for (const node of branches) {
      const branch = node.branch as {
        when: string;
        then: { id: string; uses: string }[];
        else: unknown[];
      };
      assertEquals(branch.when, '$input.gates == "plan"', id);
      assertEquals(
        branch.then.map((step) => step.uses),
        node.id === VARIANT_CHAINS[id].signoff
          ? ["human.approval", undefined, "workflow.stop"]
          : ["human.approval"],
        id,
      );
      assertEquals(branch.else, [], id);
    }
    assert(
      !steps.some((step) => step.uses === "human.approval"),
      `${id} has a bare human.approval step`,
    );
    assert(
      !steps.some((step) => step.uses !== undefined && step.if !== undefined),
      `${id} has a step with an if that later steps need`,
    );
  }
});

test("each Deliver preset's digest is the digest of its definition, so an edited template cannot keep a stale one (#429)", async () => {
  const { WORKFLOW_PRESETS } = await import(
    "../../packages/contracts/src/workflow-presets.ts"
  );
  const { canonicalJson, sha256Hex } = await import(
    "../../apps/server/src/platform/canonical-json.ts"
  );
  for (const id of DELIVER_TEMPLATE_IDS) {
    const preset = WORKFLOW_PRESETS.find((candidate) => candidate.id === id);
    assert(preset, id);
    assertEquals(
      preset.digest,
      await sha256Hex(canonicalJson(deliverTemplateDefinition(id))),
      id,
    );
    assertEquals(
      JSON.parse(preset.sourceYaml),
      JSON.parse(JSON.stringify(preset.spec)),
      id,
    );
  }
});

test("a template hands a step only the brief or a document an earlier writer published under its slot (#429)", () => {
  const slotSources = (value: unknown, found: string[] = []): string[] => {
    if (Array.isArray(value)) value.forEach((v) => slotSources(v, found));
    else if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (Array.isArray(record.inputs)) {
        for (const slot of record.inputs) {
          const from = (slot as { from?: unknown }).from;
          if (typeof from === "string") found.push(from);
        }
      }
      for (const child of Object.values(record)) slotSources(child, found);
    }
    return found;
  };
  for (const id of DELIVER_TEMPLATE_IDS) {
    for (const from of slotSources(deliverTemplateDefinition(id))) {
      assert(
        from === "$step.brief.artifact.versionId" ||
          from ===
            "$step.phases.fix.fix_the_review_findings.outputs.fix_report" ||
          from ===
            "$step.verification_fix.fix_the_verification_findings.outputs.fix_report" ||
          from === "$repeat.currentCandidate.verification" ||
          from === "$step.verification_fix.currentCandidate.verification" ||
          from === "$run.decisions" ||
          from === "$repeat.currentCandidate.plan" ||
          /^\$step\.[a-z]+_signoff\.document$/.test(from) ||
          /^\$step\.([a-z_]+)\.outputs\.\1$/.test(from),
        `${id}: ${from}`,
      );
    }
  }
});

test("every model step of a template reads what people decided in the run (#429)", () => {
  const modelSteps = [
    "agent.freeform",
    "review.independent",
    "harness.implement",
    "harness.repair",
  ];
  type Node = {
    id?: string;
    uses?: string;
    inputs?: { name: string; from: string }[];
  };
  const stepsOf = (value: unknown, found: Node[] = []): Node[] => {
    if (value === null || typeof value !== "object") return found;
    if (modelSteps.includes((value as Node).uses ?? "")) {
      found.push(value as Node);
    }
    for (const child of Object.values(value)) stepsOf(child, found);
    return found;
  };
  for (const id of DELIVER_TEMPLATE_IDS) {
    const steps = stepsOf(deliverTemplateDefinition(id));
    assert(steps.some((step) => step.uses === "harness.implement"), id);
    assertEquals(
      steps.filter((step) =>
        !step.inputs?.some((slot) =>
          slot.name === "decisions" && slot.from === "$run.decisions"
        )
      ).map((step) => step.id),
      [],
      id,
    );
  }
});

test("the build step reads the approved plan's document, not only the brief (#429)", async () => {
  const planStepOf: Record<DeliverTemplateId, string> = {
    "deliver-oneshot": "plan",
    "deliver-lean": "outline",
    "deliver-full": "plan",
    "deliver-prd": "plan",
  };
  for (const id of DELIVER_TEMPLATE_IDS) {
    const definition = deliverTemplateDefinition(id);
    await compile(definition);
    const steps = definition.steps as readonly Record<string, unknown>[];
    const planStep = planStepOf[id];
    assert(steps.some((step) => step.id === planStep), `${id}: ${planStep}`);
    const phases = steps.find((step) => step.id === "phases") as {
      forEach: {
        items: string;
        as: string;
        steps: readonly { id: string; with: Record<string, unknown> }[];
      };
    };
    const { signoff } = VARIANT_CHAINS[id];
    assertEquals(
      phases.forEach.items,
      `$step.${signoff}.document.facts.phases`,
      id,
    );
    assertEquals(phases.forEach.as, "phase", id);
    const build = phases.forEach.steps.find((step) =>
      step.id === "build_the_phase"
    )!;
    assertEquals(
      [build.with.planArtifact, build.with.phase],
      [`$step.${signoff}.document.versionId`, "$each.phase"],
      id,
    );
  }
});

test("the build and fix steps read the brief, the plan and the run decisions (#2015)", async () => {
  type Node = { id?: string; uses?: string; inputs?: { name: string }[] };
  const stepsOf = (value: unknown, found: Node[] = []): Node[] => {
    if (value === null || typeof value !== "object") return found;
    const uses = (value as Node).uses;
    if (uses === "harness.implement" || uses === "harness.repair") {
      found.push(value as Node);
    }
    for (const child of Object.values(value)) stepsOf(child, found);
    return found;
  };
  for (const id of DELIVER_TEMPLATE_IDS) {
    await compile(deliverTemplateDefinition(id));
    assertEquals(
      stepsOf(deliverTemplateDefinition(id)).map((step) => [
        step.id,
        step.inputs?.map((slot) => slot.name),
      ]),
      [
        ["build_the_phase", ["brief", "plan", "decisions"]],
        ["fix_the_review_findings", ["brief", "plan", "decisions"]],
        [
          "fix_the_verification_findings",
          ["verification", "brief", "plan", "decisions"],
        ],
      ],
      id,
    );
  }
});

test("each phase review reads the brief and plan, and a rereview also reads the fix report (#429)", async () => {
  type Node = { id?: string; uses?: string; inputs?: { name: string }[] };
  const reviewsOf = (value: unknown, found: Node[] = []): Node[] => {
    if (value === null || typeof value !== "object") return found;
    if ((value as Node).uses === "review.independent") {
      found.push(value as Node);
    }
    for (const child of Object.values(value)) reviewsOf(child, found);
    return found;
  };
  for (const id of DELIVER_TEMPLATE_IDS) {
    await compile(deliverTemplateDefinition(id));
    const reviews = reviewsOf(deliverTemplateDefinition(id));
    assertEquals(
      reviews.map((step) => [step.id, step.inputs?.map((slot) => slot.name)]),
      [
        ["review_the_phase", ["brief", "plan", "decisions"]],
        ["review_the_fix", ["brief", "plan", "dispositions", "decisions"]],
        [
          "review_the_verification_fix",
          ["brief", "plan", "dispositions", "decisions"],
        ],
      ],
      id,
    );
  }
});

test("every Deliver template pushes its run branch and opens the pull request after verification, then ends (#429 G4)", () => {
  const tailOf = (id: DeliverTemplateId) => {
    const steps = (deliverTemplateDefinition(id) as unknown as {
      steps: Record<string, unknown>[];
    }).steps;
    return steps.slice(-10);
  };
  for (const id of DELIVER_TEMPLATE_IDS) {
    const [
      verification,
      fix,
      verdict,
      describe,
      merge,
      mergeCheck,
      mergeVerdict,
      push,
      open,
      done,
    ] = tailOf(id);
    assertEquals(merge.uses, "delivery.merge_target", id);
    assertEquals(merge.needs, ["pr_description"], id);
    assertEquals(merge.with, {
      repositoryId: "$input.repositoryId",
      headSha: "$delivery.headSha",
    }, id);
    assertEquals(mergeCheck.uses, "quality.check", id);
    assertEquals(mergeCheck.needs, ["merge_target"], id);
    assertEquals(mergeCheck.with, {
      repositoryId: "$input.repositoryId",
      revision: "$step.merge_target.headSha",
      checks: "$delivery.checkIds",
    }, id);
    assertEquals(mergeVerdict.needs, ["check_the_merge"], id);
    assertEquals(
      (mergeVerdict.branch as { when: string }).when,
      "$step.check_the_merge.allRequired != true",
      id,
    );
    assertEquals(verification.id, "verification", id);
    assertEquals(fix.id, "verification_fix", id);
    assertEquals(fix.needs, ["verification"], id);
    assertEquals(verdict.id, "verification_result", id);
    assertEquals(verdict.needs, ["verification_fix"], id);
    assertEquals(
      (verdict.branch as { when: string }).when,
      '$step.verification_fix.currentCandidate.status == "changes"',
      id,
    );
    const [keep, stop] = (verdict.branch as {
      then: { id: string; uses: string; needs?: string[]; with: unknown }[];
    }).then;
    assertEquals(keep.uses, "delivery.push_run_branch", id);
    assertEquals(keep.with, {
      repositoryId: "$input.repositoryId",
      headSha: "$step.verification_fix.currentCandidate.headSha",
    }, id);
    assertEquals(stop.needs, [keep.id], id);
    assertEquals(
      stop.with,
      { outcome: "needs_human", reason: UNVERIFIED_STOP_SENTENCE },
      id,
    );
    assert(isDeliverStopSentence(UNVERIFIED_STOP_SENTENCE), id);
    assertEquals(describe.id, "pr_description", id);
    assertEquals(describe.uses, "agent.freeform", id);
    assertEquals(describe.role, "writer", id);
    assertEquals(describe.needs, ["verification_result"], id);
    assertEquals(describe.outputs, [
      {
        name: "pr_description",
        kind: "bakery-pr-description-repository-rules",
      },
    ], id);
    assertEquals(push.uses, "delivery.push_run_branch", id);
    assertEquals(push.needs, ["merge_result"], id);
    assertEquals(push.with, {
      repositoryId: "$input.repositoryId",
      headSha: "$step.merge_target.headSha",
    }, id);
    assertEquals(open.uses, "delivery.open_pull_request", id);
    assertEquals(open.needs, ["push_run_branch"], id);
    assertEquals(open.with, {
      repositoryId: "$input.repositoryId",
      headBranch: "$step.push_run_branch.branch",
      headSha: "$step.merge_target.headSha",
      evidence: [{
        artifactId:
          "$step.verification_fix.currentCandidate.verification.artifactId",
        versionId:
          "$step.verification_fix.currentCandidate.verification.versionId",
        sha256: "$step.verification_fix.currentCandidate.verification.sha256",
      }],
      evidenceFacts: ["status=approve"],
      description: {
        artifactId: "$step.pr_description.outputs.pr_description.artifactId",
        versionId: "$step.pr_description.outputs.pr_description.versionId",
        sha256: "$step.pr_description.outputs.pr_description.sha256",
      },
    }, id);
    for (const step of [push, open]) {
      assertEquals(
        (step.effectKey as string[]).slice(1),
        ["$task.id", "$step.merge_target.headSha"],
        `${id}: ${step.id} is keyed to the task and the head`,
      );
    }
    assertEquals(done.needs, ["open_pull_request"], id);
  }
});

function isJsonObject(
  value: JsonValue,
): value is { readonly [key: string]: JsonValue } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function runDeliver(
  statuses: readonly string[],
  { builtHead = "head-0", blockingFindings = [] }: {
    readonly builtHead?: string;
    readonly blockingFindings?: readonly JsonValue[];
  } = {},
) {
  const { result } = await compileWorkflowDocumentDetailed(
    deliverTemplateDefinition("deliver-oneshot"),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  const queue = [...statuses];
  const document = (id: string, facts: Record<string, JsonValue> = {}) => ({
    artifactId: `${id}-artifact`,
    versionId: `${id}-version`,
    sha256: "a".repeat(64),
    facts,
  });
  let repairs = 0;
  const script: Script = (step: Dispatch) => {
    const dispatch = step as ActionDispatch;
    switch (dispatch.action) {
      case "task.brief":
        return completed({ artifact: { versionId: "brief-version" } });
      case "agent.freeform": {
        if (dispatch.id === "plan") {
          return completed({
            outputs: {
              plan: document("plan", { phases: ["one"], phaseCount: 1 }),
            },
          });
        }
        if (
          dispatch.id === "verification" || dispatch.id === "verify_the_fix"
        ) {
          const status = queue.shift() ?? "approve";
          return completed({
            outputs: {
              verification: document(`${dispatch.id}-${status}`, { status }),
            },
          });
        }
        return completed({ outputs: { [dispatch.id]: document(dispatch.id) } });
      }
      case "harness.implement":
        return completed({ headSha: builtHead });
      case "harness.repair":
        repairs += 1;
        return completed({
          headSha: `head-${repairs}`,
          outputs: { fix_report: document(`fix-${repairs}`) },
        });
      case "quality.check":
        return completed({
          baseSha: "base",
          policyDigest: "policy",
          allRequired: true,
          checkRunIds: [],
          failedCheckIds: [],
        });
      case "review.independent":
        return completed({
          blockingFindings: [],
          decision: { decision: "proceed", reason: "ok" },
          reviewId: "review",
          findings: [],
          outputs: { review: document("review", { status: "approve" }) },
        });
      case "delivery.merge_target":
        return completed({ headSha: "merged-head" });
      case "delivery.push_run_branch":
        return completed({ branch: "run-branch" });
      case "workflow.stop": {
        const input = dispatch.input;
        const done = isJsonObject(input) && input["outcome"] === "done";
        return done ? completed(input) : { status: "needs_human" };
      }
      default:
        return completed(dispatch.input);
    }
  };
  return drive(
    result.document,
    script,
    {
      inputs: { repositoryId: REPO_ID, brief: {}, gates: "none" },
      task: { id: "task" },
      delivery: {
        headSha: "head-0",
        checkIds: [],
        blockingFindings: [...blockingFindings],
        failedChecks: [],
      },
      run: { decisions: [] },
    },
    nextStepWithLoopBounds,
  );
}

const keyIn = (trace: readonly string[], suffix: string) =>
  trace.filter((key) => key.endsWith(suffix));

test("a run whose verification asks for changes repairs on the same run and then reaches the pull request (#2007)", async () => {
  const { trace, dispatched } = await runDeliver(["changes", "approve"]);
  assertEquals(keyIn(trace, "fix_the_verification_findings"), [
    "verification_fix@1.fix_the_verification_findings",
  ]);
  assertEquals(keyIn(trace, "verify_the_fix"), [
    "verification_fix@1.verify_the_fix",
  ]);
  const repair = dispatched.find((step) =>
    step.key === "verification_fix@1.fix_the_verification_findings"
  ) as ActionDispatch;
  const slot = repair.inputs!.find((input) => input.slot === "verification")!;
  assertEquals(
    (slot.value as { versionId: string }).versionId,
    "verification-changes-version",
  );
  const given = repair.input as Record<string, unknown>;
  assertEquals(given.findings, []);
  assertEquals(given.failedChecks, []);
  assertEquals(keyIn(trace, "stop_on_failed_verification"), []);
  assertEquals(keyIn(trace, "push_unverified_branch"), []);
  assert(trace.includes("pr_description"));
  assert(trace.includes("open_pull_request"));
});

test("a verification fix is given the blocking findings of the last review, not an empty list (#2175)", async () => {
  const finding = {
    fingerprint: "f1",
    severity: "blocker",
    blocking: true,
    path: "packages/contracts/src/workflow-presets.ts",
    line: 550,
    detail: "DELIVER_PRESET_DIGESTS still holds the revision-21 values.",
  };
  const { dispatched } = await runDeliver(["changes", "changes", "approve"], {
    blockingFindings: [finding],
  });
  const repairs = dispatched.filter((step) =>
    step.key.endsWith("fix_the_verification_findings")
  ) as ActionDispatch[];
  assertEquals(repairs.length, 2);
  for (const repair of repairs) {
    const given = repair.input as Record<string, unknown>;
    assertEquals(given.findings, [finding]);
  }
});

test("each verification fix round reviews the new head before the verifier judges it (#2149)", async () => {
  const { trace } = await runDeliver(["changes", "changes", "approve"]);
  for (const round of [1, 2]) {
    const review = trace.indexOf(
      `verification_fix@${round}.review_the_verification_fix`,
    );
    const verify = trace.indexOf(`verification_fix@${round}.verify_the_fix`);
    assert(review >= 0 && verify >= 0, JSON.stringify(trace));
    assert(review < verify, JSON.stringify(trace));
  }
  for (const id of DELIVER_TEMPLATE_IDS) {
    const loop = (deliverTemplateDefinition(id) as unknown as {
      steps: {
        id: string;
        repeat?: { steps: { id: string; needs?: string[] }[] };
      }[];
    }).steps.find((step) => step.id === "verification_fix")!;
    const ids = loop.repeat!.steps.map((step) => step.id);
    assert(
      ids.indexOf("review_the_verification_fix") <
        ids.indexOf("verify_the_fix"),
      id,
    );
    assertEquals(
      loop.repeat!.steps.find((step) => step.id === "verify_the_fix")!.needs,
      ["review_the_verification_fix"],
      id,
    );
  }
});

test("a phase that changed no file still has its checks and review run on the unchanged head (#2008)", async () => {
  const { trace, dispatched } = await runDeliver(["approve"], {
    builtHead: "base",
  });
  const check = dispatched.find((step) =>
    step.key.endsWith("check_the_phase")
  ) as ActionDispatch | undefined;
  assert(check !== undefined, JSON.stringify(trace));
  assertEquals((check.input as Record<string, unknown>).revision, "base");
  assertEquals(keyIn(trace, "review_the_phase").length, 1);
  assertEquals(keyIn(trace, "stop_on_a_failed_phase"), []);
  assert(trace.includes("open_pull_request"));
});

test("a run whose verification passes first time starts no repair round (#2007)", async () => {
  const { trace } = await runDeliver(["approve"]);
  assertEquals(keyIn(trace, "fix_the_verification_findings"), []);
  assert(trace.includes("open_pull_request"));
});

test("a run whose verification still asks for changes at the cap stops with the unverified sentence and opens no pull request (#2007)", async () => {
  const { trace, dispatched } = await runDeliver(
    Array.from({ length: FIX_LOOP_ALLOWED_TRIES + 1 }, () => "changes"),
  );
  assertEquals(
    keyIn(trace, "fix_the_verification_findings").length,
    FIX_LOOP_ALLOWED_TRIES,
  );
  const stop = dispatched.find((step) =>
    step.key.endsWith("stop_on_failed_verification")
  ) as ActionDispatch;
  assertEquals(stop.input, {
    outcome: "needs_human",
    reason: UNVERIFIED_STOP_SENTENCE,
  });
  assertEquals(keyIn(trace, "open_pull_request"), []);
  const push = keyIn(trace, "push_unverified_branch");
  assertEquals(push.length, 1);
  assert(
    trace.indexOf(push[0]!) <
      trace.indexOf(keyIn(trace, "stop_on_failed_verification")[0]!),
    JSON.stringify(trace),
  );
  const pushed = dispatched.find((step) =>
    step.key.endsWith("push_unverified_branch")
  ) as ActionDispatch;
  assertEquals(pushed.input, {
    repositoryId: REPO_ID,
    headSha: `head-${FIX_LOOP_ALLOWED_TRIES}`,
  });
  const last = dispatched.find((step) =>
    step.key ===
      `verification_fix@${FIX_LOOP_ALLOWED_TRIES}.fix_the_verification_findings`
  ) as ActionDispatch;
  assertEquals(
    (last.inputs!.find((input) => input.slot === "verification")!.value as {
      versionId: string;
    }).versionId,
    `verify_the_fix-changes-version`,
  );
});

const withFixLoopMax = (id: DeliverTemplateId, max: number): unknown => {
  const document = JSON.parse(JSON.stringify(deliverTemplateDefinition(id)));
  const setMax = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(setMax);
    else if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const repeat = record.repeat as Record<string, unknown> | undefined;
      if (repeat !== undefined && repeat.allow !== undefined) repeat.max = max;
      Object.values(record).forEach(setMax);
    }
  };
  setMax(document);
  return document;
};

test("the fix loop allows three tries, raises to seven by a limit decision, and an eighth cannot fit the seven day clock (#429)", async () => {
  assertEquals(FIX_LOOP_ALLOWED_TRIES, 3);
  assertEquals(FIX_LOOP_MAX_TRIES, 7);
  const withFixLoop = DELIVER_TEMPLATE_IDS.filter((id) =>
    JSON.stringify(deliverTemplateDefinition(id)).includes('"allow"')
  );
  assert(withFixLoop.length > 0);
  for (const id of withFixLoop) {
    const fitted = await compile(withFixLoopMax(id, FIX_LOOP_MAX_TRIES));
    assert(fitted.ok, id);
    const { result } = await compileWorkflowDocumentDetailed(
      withFixLoopMax(id, FIX_LOOP_MAX_TRIES + 1),
      { catalog: defaultWorkflowCompilerCatalog() },
    );
    assert(!result.ok, `${id} compiles with an eighth try`);
    assertEquals(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      ["expansion_wall_clock_exceeded"],
      id,
    );
  }
});

const SHARED_STEP_IDS = [
  "phases",
  "build_result",
  "verification",
  "verification_fix",
  "verification_result",
  "merge_target",
  "check_the_merge",
  "merge_result",
  "push_run_branch",
  "open_pull_request",
  "done",
] as const;

function sharedStepsOf(id: DeliverTemplateId): string {
  const steps = deliverTemplateDefinition(id).steps as readonly Record<
    string,
    unknown
  >[];
  const phases = steps.find((step) => step.id === "phases") as {
    forEach: { items: string };
  };
  const [, plan, output] = /^\$step\.([a-z_]+)\.([a-z_]+)\./.exec(
    phases.forEach.items,
  )!;
  const shared = SHARED_STEP_IDS.map((stepId) => {
    const step = steps.find((candidate) => candidate.id === stepId);
    assert(step !== undefined, `${id} has no ${stepId} step`);
    return stepId === "phases" ? { ...step, needs: [] } : step;
  });
  return JSON.stringify(shared).replaceAll(
    `$step.${plan}.${output}`,
    "$step.PLAN.PLAN",
  );
}

test("the four templates share the same build and finish steps, so none can drift from the others (#429, G14)", () => {
  const [first, ...others] = DELIVER_TEMPLATE_IDS;
  const expected = sharedStepsOf(first);
  assert(expected.includes("$step.PLAN.PLAN"));
  for (const id of others) assertEquals(sharedStepsOf(id), expected, id);
});

const VARIANT_CHAINS: Readonly<
  Record<DeliverTemplateId, {
    readonly chain: readonly string[];
    readonly planStep: string;
    readonly signoff: string;
    readonly approves: string;
  }>
> = {
  "deliver-oneshot": {
    chain: [
      "brief",
      "plan",
      "plan_size",
      "plan_signoff",
      "phases",
      "build_result",
    ],
    planStep: "plan",
    signoff: "plan_signoff",
    approves: "Approve the plan before the build starts.",
  },
  "deliver-lean": {
    chain: [
      "brief",
      "questions",
      "research",
      "outline",
      "outline_review",
      "outline_review_verdict",
      "outline_signoff",
      "phases",
      "build_result",
    ],
    planStep: "outline",
    signoff: "outline_signoff",
    approves: "Approve the outline before the build starts.",
  },
  "deliver-full": {
    chain: [
      "brief",
      "questions",
      "research",
      "design",
      "design_signoff",
      "outline",
      "plan",
      "plan_review",
      "plan_review_verdict",
      "plan_signoff",
      "phases",
      "build_result",
    ],
    planStep: "plan",
    signoff: "plan_signoff",
    approves: "Approve the plan before the build starts.",
  },
  "deliver-prd": {
    chain: [
      "brief",
      "research",
      "prd",
      "prd_signoff",
      "tdd",
      "tdd_signoff",
      "plan",
      "plan_review",
      "plan_review_verdict",
      "plan_signoff",
      "phases",
      "build_result",
    ],
    planStep: "plan",
    signoff: "plan_signoff",
    approves: "Approve the plan before the build starts.",
  },
};

test("each variant runs one chain of steps, each needing the one before it, and builds from the document its own sign-off approves (#429)", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const expected = VARIANT_CHAINS[id];
    const steps = deliverTemplateDefinition(id).steps as readonly Record<
      string,
      unknown
    >[];
    const ids = steps.map((step) => step.id as string);
    assertEquals(ids.slice(0, expected.chain.length), [...expected.chain], id);
    assertEquals(
      ids.slice(expected.chain.length),
      [
        "verification",
        "verification_fix",
        "verification_result",
        "pr_description",
        "merge_target",
        "check_the_merge",
        "merge_result",
        "push_run_branch",
        "open_pull_request",
        "done",
      ],
      id,
    );
    steps.forEach((step, index) => {
      assertEquals(
        step.needs ?? [],
        index === 0 ? [] : [ids[index - 1]],
        `${id}: ${step.id}`,
      );
    });
    const phases = steps.find((step) => step.id === "phases") as {
      needs: string[];
      forEach: { items: string };
    };
    assertEquals(phases.needs, [expected.signoff], id);
    assert(
      phases.forEach.items.startsWith(`$step.${expected.signoff}.document.`),
      `${id}: phases read ${phases.forEach.items}`,
    );
    const exported = (steps.find((step) => step.id === expected.signoff) as {
      branch: { outputs: { document: { then: string; else: string } } };
    }).branch.outputs.document;
    assertEquals(
      exported.else,
      `$step.${expected.planStep}.outputs.${expected.planStep}`,
      id,
    );
    assertEquals(
      exported.then,
      `$step.${expected.signoff}.revise.currentCandidate.plan`,
      id,
    );
    const signoff = steps.find((step) => step.id === expected.signoff) as {
      branch: { then: { with: { prompt: string } }[] };
    };
    assertEquals(signoff.branch.then[0].with.prompt, expected.approves, id);
  }
});

test("request changes at the last sign-off redoes the document and asks again, a bounded number of times (#1985)", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const { signoff } = VARIANT_CHAINS[id];
    const steps = deliverTemplateDefinition(id).steps as readonly Record<
      string,
      unknown
    >[];
    const gate = steps.find((step) => step.id === signoff) as {
      branch: {
        then: {
          id: string;
          with?: Record<string, unknown>;
          repeat?: {
            max: number;
            until: string;
            steps: { id: string; with?: Record<string, unknown> }[];
          };
        }[];
      };
    };
    const [approve, revise, stop] = gate.branch.then;
    assertEquals(approve.id, "approve", id);
    assertEquals(approve.with?.onRequestChanges, "continue", id);
    assertEquals(revise.id, "revise", id);
    assertEquals(revise.repeat?.max, 3, id);
    assertEquals(
      revise.repeat?.until,
      '$repeat.currentCandidate.decision != "request_changes"',
      id,
    );
    assertEquals(revise.repeat?.steps.map((step) => step.id), [
      "rewrite",
      "approve_again",
    ], id);
    assertEquals(
      revise.repeat?.steps[1].with?.onRequestChanges,
      "continue",
      id,
    );
    assertEquals(stop.id, "unapproved", id);
    const firstDraft = steps.find((step) =>
      step.id === VARIANT_CHAINS[id].planStep
    ) as { with: Record<string, unknown> };
    const rewrite = revise.repeat?.steps[0].with ?? {};
    assertEquals(rewrite.repositoryId, firstDraft.with.repositoryId, id);
    assertEquals(rewrite.revision, firstDraft.with.revision, id);
    assertEquals(rewrite.allowedTools, firstDraft.with.allowedTools, id);
    assert(
      String(rewrite.prompt).includes(
        "The task repository at the run base commit is your current working directory",
      ),
      id,
    );
    const earlier = steps.filter((step) =>
      typeof step.id === "string" && step.id !== signoff &&
      step.id.endsWith("_signoff")
    ) as { branch: { then: { with: Record<string, unknown> }[] } }[];
    for (const other of earlier) {
      assertEquals(other.branch.then[0].with.onRequestChanges, undefined, id);
    }
  }
});

test("the audit names each gap with its design reference and what stands in for it (#429)", () => {
  assert(DELIVER_TEMPLATE_AUDIT_GAPS.length > 0);
  for (const gap of DELIVER_TEMPLATE_AUDIT_GAPS) {
    assert(gap.construct.length > 0 && gap.stand_in.length > 0);
    assert(/^[AG]\d+/.test(gap.design), gap.design);
  }
  assertNotEquals(
    DELIVER_TEMPLATE_AUDIT_GAPS.map((g) => g.construct).length,
    0,
  );
});

const RUN_TIME_VALUES: ReadonlyMap<string, string> = new Map([
  ["$input.repositoryId", "6f0e0c52-2f55-4f7b-9d53-3c1f7a2b9e10"],
  ["$delivery.headSha", "a".repeat(40)],
  ["$delivery.baseSha", "b".repeat(40)],
]);

test("every freeform step of a built-in template fits the input its worker action accepts (#429)", () => {
  const accepts = registeredWorkerActionInputSchema("agent.freeform");
  let checked = 0;
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value !== "object" || value === null) return;
    const node = value as Record<string, unknown>;
    if (node.uses === "agent.freeform") {
      checked += 1;
      const parsed = accepts.safeParse(
        Object.fromEntries(
          Object.entries(node.with as Record<string, unknown>).map(
            ([name, value]) => [
              name,
              typeof value === "string"
                ? RUN_TIME_VALUES.get(value) ?? value
                : value,
            ],
          ),
        ),
      );
      assert(parsed.success, `${node.id}: ${parsed.error?.message}`);
    }
    Object.values(node).forEach(visit);
  };
  for (const preset of WORKFLOW_PRESETS) visit(preset.spec);
  assert(checked > 0);
});

test("every document a Deliver template writes names one of Bakery's kinds (#429)", () => {
  const kinds: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (typeof value !== "object" || value === null) return;
    const node = value as Record<string, unknown>;
    if (typeof node.uses === "string" && Array.isArray(node.outputs)) {
      for (const slot of node.outputs as readonly { kind: string }[]) {
        kinds.push(slot.kind);
      }
    }
    Object.values(node).forEach(visit);
  };
  for (const id of DELIVER_TEMPLATE_IDS) visit(deliverTemplateDefinition(id));
  assertEquals(
    [...new Set(kinds)].sort(),
    [...BUILT_IN_ARTIFACT_KINDS.values()]
      .filter((definition) =>
        !isWriterPrivateKind(definition) &&
        definition.key !== VIDEO_FACTORY_STORYBOARD_KIND &&
        definition.key !== "bakery-pr-description"
      )
      .map((definition) => definition.key).sort(),
  );
  for (const definition of BUILT_IN_ARTIFACT_KINDS.values()) {
    assertEquals(artifactKindDefinitionDefects(definition), [], definition.key);
  }
});

test("an output slot may name a kebab-case kind key, and a trailing or doubled hyphen is refused (#429)", () => {
  for (const kind of ["render-cut", "bakery-plan", "outline_review", "plan"]) {
    assert(OUTPUT_SLOT_KIND.test(kind), kind);
  }
  for (const kind of ["render-", "render--cut", "-cut", "Plan", "a.b"]) {
    assert(!OUTPUT_SLOT_KIND.test(kind), kind);
  }
});

test("every Deliver planning prompt tells the planner the whole description is the request", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    assert(
      JSON.stringify(deliverTemplateDefinition(id)).includes(
        FOLLOW_WHOLE_DESCRIPTION_RULE,
      ),
      id,
    );
  }
});

test("the plan skill tells the planner to name what it set aside", async () => {
  const text = await readFile(
    new URL(
      "../../apps/server/src/modules/catalog/bundled-skills/bakery-write-the-plan/SKILL.md",
      import.meta.url,
    ),
    "utf8",
  );
  assert(
    text.replace(/\s+/g, " ").includes(
      "If the plan leaves out any part of the description, add a section headed `## Set aside` before the phases that quotes or names each part set aside and gives the reason. If nothing is set aside, say so in one line.",
    ),
  );
});

test("every Deliver planning prompt tells the planner to open and cite attached references", () => {
  for (const id of DELIVER_TEMPLATE_IDS) {
    const planning = JSON.stringify(deliverTemplateDefinition(id));
    assertEquals(
      planning.split(ATTACHED_REFERENCES_RULE).length,
      planning.split(FOLLOW_WHOLE_DESCRIPTION_RULE).length,
      id,
    );
    assert(planning.includes(ATTACHED_REFERENCES_RULE), id);
  }
  assert(ATTACHED_REFERENCES_RULE.includes("images included"));
  assert(ATTACHED_REFERENCES_RULE.includes("`## References`"));
  assert(
    ATTACHED_REFERENCES_RULE.includes(
      "If nothing was attached, leave that section out.",
    ),
  );
});

test("the plan skill tells the planner to open and cite attached references", async () => {
  const text = await readFile(
    new URL(
      "../../apps/server/src/modules/catalog/bundled-skills/bakery-write-the-plan/SKILL.md",
      import.meta.url,
    ),
    "utf8",
  );
  assert(
    text.replace(/\s+/g, " ").includes(
      "If anything was attached, add a section headed `## References` before the phases that names each attached file you used and what you took from it. If nothing was attached, leave that section out.",
    ),
  );
});
