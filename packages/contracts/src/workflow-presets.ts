/**
 * Code-owned workflow presets. A preset is a fixed workflow specification the
 * server materializes, per organization, as a published and digest-verified
 * workflow version when a run starts with `presetId`.
 */

import {
  DELIVER_TEMPLATE_IDS,
  deliverTemplateDefinition,
  type DeliverTemplateId,
} from "./deliver-templates.ts";
import { CONTENT_FACTORY_DEFINITION } from "./content-factory-template.ts";
import { canonicalJson, sha256Hex } from "./workflow-compiler/canonical.ts";
import { FAILED_MERGE_CHECK_STOP_SENTENCE } from "./review-evidence.ts";
import {
  VIDEO_FACTORY_DEFINITION,
  VIDEO_FACTORY_MEDIA_READ,
} from "./video-factory-template.ts";
import {
  boundImplementInstructions,
  fitImplementInstructions,
  IMPLEMENT_INSTRUCTIONS_MAX_LENGTH,
} from "./implement-instructions.ts";

export const WORKFLOW_PRESET_IDS = Object.freeze(
  [
    "fixed-coding",
    "fixed-coding-reviewed",
    "review-pull-request",
    "deliver-oneshot",
    "deliver-lean",
    "deliver-full",
    "deliver-prd",
    "content-factory",
    "video-factory",
  ] as const,
);

export type WorkflowPresetId = typeof WORKFLOW_PRESET_IDS[number];

export const TICKET_PRESET_IDS = Object.freeze(
  ["fixed-coding", "fixed-coding-reviewed", "content-factory"] as const,
);

/** A preset written as the flat fixed workflow the retired executor ran. */
export type FixedWorkflowPresetSpec = Readonly<{
  kind: "fixed";
  workflow: Readonly<{ kind: "fixed" }>;
  steps: readonly Readonly<{
    id: string;
    uses: string;
    with: Readonly<Record<string, string>>;
  }>[];
}>;

/**
 * A preset written as the ordinary workflow document a customer publishes (the
 * compiler grammar). A preset in this form is a plan: its stages sit in a
 * container, so the engine decides its steps and the flat executor refuses it.
 */
export type WorkflowPresetDocument = Readonly<{
  apiVersion: "bakery.dev/v1";
  kind: "workflow";
  name: string;
  description: string;
  inputs: Readonly<
    Record<
      string,
      Readonly<{ type: string; required: boolean; enum?: readonly string[] }>
    >
  >;
  steps: readonly Readonly<Record<string, unknown>>[];
}>;

export type PresetMediaRead = Readonly<{
  stages: readonly string[];
  stepStages: Readonly<Record<string, string>>;
  repeated: Readonly<{ group: string; step: string }> | null;
  recutLimit: number | null;
}>;

/** The flat form, under the name every reader knows it by today. */
export type WorkflowPresetSpec = FixedWorkflowPresetSpec;

/**
 * Either grammar a preset can be published in; both compile to the same
 * actions. Readers narrow this explicitly, so the flip to a document is one
 * change per reader rather than a silent widening.
 */
export type WorkflowPresetSource =
  | WorkflowPresetSpec
  | WorkflowPresetDocument;

/**
 * Step input references the workflow runtime resolves from run state rather
 * than from the run inputs or one named step. Each is a pure function of the
 * run snapshot and the recorded step outputs, so admission and the claim-time
 * re-derivation of a job input always agree.
 */
export const DELIVERY_REFERENCES = Object.freeze(
  {
    /** Head commit of the run's current candidate revision. */
    headSha: "$delivery.headSha",
    /** Ids of every fixed policy command of the pinned repository profile. */
    checkIds: "$delivery.checkIds",
    /** Required checks that did not pass on the candidate, as repair evidence. */
    failedChecks: "$delivery.failedChecks",
    /** Blocking findings of the latest independent review, blocker first. */
    blockingFindings: "$delivery.blockingFindings",
    baseSha: "$delivery.baseSha",
  } as const,
);

/**
 * The references that read earlier step outputs. Strict preset admission
 * resolves each step before any output exists, so it measures a step that
 * carries one of these from its literal input; `checkIds` is absent because
 * the pinned profile alone resolves it.
 */
export const DELIVERY_STEP_OUTPUT_REFERENCES: readonly string[] = Object.freeze(
  [
    DELIVERY_REFERENCES.headSha,
    DELIVERY_REFERENCES.failedChecks,
    DELIVERY_REFERENCES.blockingFindings,
  ],
);

/** Stage ids of the fixed build workflow, in order. */
export const WORKFLOW_STAGE_IDS = Object.freeze(
  ["discuss", "plan", "implement", "review"] as const,
);
export type WorkflowStageId = typeof WORKFLOW_STAGE_IDS[number];

/** What a stage waits for before the next one may start. */
export type WorkflowStageWaits = "automatic" | "human_approval";

export type WorkflowStageDefinition = Readonly<{
  id: WorkflowStageId;
  /** Default wait; a task's approval policy may select `human_approval` for stages marked selectable. */
  waits: WorkflowStageWaits;
  /** Whether a task's approval policy may choose how this stage waits. */
  policySelectable: boolean;
}>;

export type WorkflowPresetDefinition = Readonly<{
  id: WorkflowPresetId;
  revision: number;
  /** Organization workflow-definition slug the preset is materialized under. */
  slug: string;
  nameKey: string;
  /** Run budget applied when the caller supplies none, in US dollars. */
  defaultBudgetLimitUsd: string;
  /** Lowercase SHA-256 of the canonical JSON of `spec`; verified by tests and at admission. */
  digest: string;
  /** Authored YAML source stored beside the normalized specification. */
  sourceYaml: string;
  spec: WorkflowPresetSource;
  /**
   * Stage policy surface. Stages are not part of `spec`, so the preset digest
   * and every already-materialized workflow version stay valid. Only the plan
   * stage can wait for a human today; the others run automatically.
   */
  stages: readonly WorkflowStageDefinition[];
  media?: PresetMediaRead;
}>;

export {
  boundImplementInstructions,
  fitImplementInstructions,
  IMPLEMENT_INSTRUCTIONS_MAX_LENGTH,
};

/** Approved plan revision frozen into a run's brief. */
export type ApprovedPlanForInstructions = Readonly<{
  planRevisionId: string;
  revision: number;
  digest: string;
  title: string;
  steps: readonly Readonly<
    { id: string; title: string; detail: string; detailShortened?: boolean }
  >[];
}>;

export function renderImplementInstructions(input: {
  title: string;
  description: string;
  referenceNotes?: string | null;
  request?: string | null;
  teamNotes?: string | null;
  approvedPlan?: ApprovedPlanForInstructions | null;
}): string {
  const lines = [`Task: ${input.title}`];
  if (input.request) {
    lines.push("", `Request for this run: ${input.request}`);
  }
  if (input.referenceNotes) lines.push("", input.referenceNotes);
  if (input.description.length > 0) {
    lines.push(
      "",
      input.request
        ? `Task description (all of it is part of the request, including notes added after the first text):\n${input.description}`
        : input.description,
    );
  }
  if (input.teamNotes) {
    lines.push("", `Team notes since the last run:\n${input.teamNotes}`);
  }
  const plan = input.approvedPlan;
  if (plan) {
    lines.push(
      "",
      `Approved plan (revision ${plan.revision}): ${plan.title}`,
    );
    plan.steps.forEach((step, index) => {
      lines.push(`${index + 1}. ${step.title}`);
      if (step.detail.length > 0) lines.push(`   ${step.detail}`);
    });
  }
  return boundImplementInstructions(lines.join("\n"));
}

/**
 * `fixed-coding` in the published grammar: the two stages inside one sequence.
 * The container is what makes a run of it a plan the engine decides, instead of
 * a flat list the preset executor runs; the actions and their order are the
 * flat preset's, only the step keys gain the sequence's prefix.
 */
export const FIXED_CODING_DEFINITION: WorkflowPresetDocument = Object.freeze({
  apiVersion: "bakery.dev/v1" as const,
  kind: "workflow" as const,
  name: "fixed-coding",
  description:
    "Freeze the task brief, implement it, check and review the candidate, push the branch and open a pull request.",
  inputs: Object.freeze({
    repositoryId: Object.freeze({ type: "uuid", required: true }),
    brief: Object.freeze({ type: "TaskBrief", required: true }),
    instructions: Object.freeze({ type: "string", required: true }),
  }),
  steps: Object.freeze([
    Object.freeze({
      id: "flow",
      steps: Object.freeze([
        Object.freeze({
          id: "brief",
          uses: "task.brief",
          with: Object.freeze({
            brief: "$input.brief",
            repositoryId: "$input.repositoryId",
          }),
        }),
        Object.freeze({
          id: "implement",
          needs: Object.freeze(["brief"]),
          uses: "harness.implement",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            planArtifact: "$step.flow.brief.artifact.versionId",
            instructions: "$input.instructions",
          }),
        }),
        Object.freeze({
          id: "check",
          needs: Object.freeze(["implement"]),
          uses: "quality.check",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            revision: "$step.flow.implement.headSha",
            checks: "$delivery.checkIds",
          }),
        }),
        Object.freeze({
          id: "review",
          needs: Object.freeze(["check"]),
          uses: "review.independent",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            revision: "$step.flow.implement.headSha",
            evidence: "$step.flow.check.checkRunIds",
          }),
        }),
        Object.freeze({
          id: "merge_target",
          needs: Object.freeze(["review"]),
          uses: "delivery.merge_target",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            headSha: "$delivery.headSha",
          }),
        }),
        Object.freeze({
          id: "check_the_merge",
          needs: Object.freeze(["merge_target"]),
          uses: "quality.check",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            revision: "$step.flow.merge_target.headSha",
            checks: "$delivery.checkIds",
          }),
        }),
        Object.freeze({
          id: "merge_result",
          needs: Object.freeze(["check_the_merge"]),
          branch: Object.freeze({
            when: "$step.flow.check_the_merge.allRequired != true",
            then: Object.freeze([
              Object.freeze({
                id: "stop_on_failed_merge_check",
                uses: "workflow.stop",
                with: Object.freeze({
                  outcome: "needs_human",
                  reason: FAILED_MERGE_CHECK_STOP_SENTENCE,
                }),
              }),
            ]),
            else: Object.freeze([]),
          }),
        }),
        Object.freeze({
          id: "push",
          needs: Object.freeze(["merge_result"]),
          uses: "delivery.push_run_branch",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            headSha: "$step.flow.merge_target.headSha",
          }),
          effectKey: Object.freeze([
            "push",
            "$task.id",
            "$step.flow.merge_target.headSha",
          ]),
        }),
        Object.freeze({
          id: "open_pull_request",
          needs: Object.freeze(["push"]),
          uses: "delivery.open_pull_request",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            headBranch: "$step.flow.push.branch",
            headSha: "$step.flow.merge_target.headSha",
          }),
          effectKey: Object.freeze([
            "pr",
            "$task.id",
            "$step.flow.merge_target.headSha",
          ]),
        }),
      ]),
    }),
  ]),
});

export const FIXED_CODING_PRESET: WorkflowPresetDefinition = Object.freeze({
  id: "fixed-coding",
  revision: 5,
  slug: "preset:fixed-coding",
  nameKey: "workflowPresets.fixedCoding.name",
  defaultBudgetLimitUsd: "12.00",
  digest: "5bc9b7b167808f3b8c4e23302e72b35c337bc92db35597589fd0ac2c72ce9ae2",
  sourceYaml: [
    "apiVersion: bakery.dev/v1",
    "kind: workflow",
    "name: fixed-coding",
    "description: Freeze the task brief, implement it, check and review the candidate, push the branch and open a pull request.",
    "inputs:",
    "  repositoryId: { type: uuid, required: true }",
    "  brief: { type: TaskBrief, required: true }",
    "  instructions: { type: string, required: true }",
    "steps:",
    "  - id: flow",
    "    steps:",
    "      - id: brief",
    "        uses: task.brief",
    "        with: { brief: $input.brief, repositoryId: $input.repositoryId }",
    "      - id: implement",
    "        needs: [brief]",
    "        uses: harness.implement",
    "        with: { repositoryId: $input.repositoryId, planArtifact: $step.flow.brief.artifact.versionId, instructions: $input.instructions }",
    "      - id: check",
    "        needs: [implement]",
    "        uses: quality.check",
    "        with: { repositoryId: $input.repositoryId, revision: $step.flow.implement.headSha, checks: $delivery.checkIds }",
    "      - id: review",
    "        needs: [check]",
    "        uses: review.independent",
    "        with: { repositoryId: $input.repositoryId, revision: $step.flow.implement.headSha, evidence: $step.flow.check.checkRunIds }",
    "      - id: merge_target",
    "        needs: [review]",
    "        uses: delivery.merge_target",
    "        with: { repositoryId: $input.repositoryId, headSha: $delivery.headSha }",
    "      - id: check_the_merge",
    "        needs: [merge_target]",
    "        uses: quality.check",
    "        with: { repositoryId: $input.repositoryId, revision: $step.flow.merge_target.headSha, checks: $delivery.checkIds }",
    "      - id: merge_result",
    "        needs: [check_the_merge]",
    "        branch:",
    "          when: $step.flow.check_the_merge.allRequired != true",
    "          then:",
    "            - id: stop_on_failed_merge_check",
    "              uses: workflow.stop",
    '              with: { outcome: needs_human, reason: "The required checks did not pass on the commit that was about to be pushed, so nothing was pushed." }',
    "          else: []",
    "      - id: push",
    "        needs: [merge_result]",
    "        uses: delivery.push_run_branch",
    "        with: { repositoryId: $input.repositoryId, headSha: $step.flow.merge_target.headSha }",
    "        effectKey: [push, $task.id, $step.flow.merge_target.headSha]",
    "      - id: open_pull_request",
    "        needs: [push]",
    "        uses: delivery.open_pull_request",
    "        with: { repositoryId: $input.repositoryId, headBranch: $step.flow.push.branch, headSha: $step.flow.merge_target.headSha }",
    "        effectKey: [pr, $task.id, $step.flow.merge_target.headSha]",
    "",
  ].join("\n"),
  spec: FIXED_CODING_DEFINITION,
  stages: Object.freeze(
    [
      Object.freeze({
        id: "discuss",
        waits: "automatic",
        policySelectable: false,
      }),
      Object.freeze({ id: "plan", waits: "automatic", policySelectable: true }),
      Object.freeze({
        id: "implement",
        waits: "automatic",
        policySelectable: false,
      }),
      Object.freeze({
        id: "review",
        waits: "automatic",
        // A task may require a person to approve a clean candidate before it
        // may merge (#37); the approval binds that exact candidate.
        policySelectable: true,
      }),
    ] as const,
  ),
});

const FIXED_CODING_STAGES = FIXED_CODING_PRESET.stages;

/**
 * The fixed coding spec extended with independent review and bounded repair.
 * Spec order is the order the rule guard reads, so `repair` sits before `check`:
 * the check then follows the last revision-producing step. `repair` is an
 * on-demand step that has no row at admission; the review result hook appends
 * a repair, check and review iteration when it decides to repair. Every
 * candidate revision, the checks, the findings and the failed checks are
 * `$delivery.*` references resolved from the frozen snapshot and the recorded
 * step outputs.
 */

/**
 * `fixed-coding-reviewed` in the published grammar: the same two stages, then a
 * check and an independent review, then the bounded repair loop of chapter 6 as
 * a repeat whose body repairs, checks and reviews again until the candidate is
 * clean. It reads the checks the pinned profile binds through `$delivery`, so a
 * run of it is a plan the engine decides, like `fixed-coding`.
 */
export const FIXED_CODING_REVIEWED_DEFINITION: WorkflowPresetDocument = Object
  .freeze({
    apiVersion: "bakery.dev/v1" as const,
    kind: "workflow" as const,
    name: "fixed-coding-reviewed",
    description:
      "Freeze the brief, implement it, then check, review and repair it a bounded number of times.",
    inputs: Object.freeze({
      repositoryId: Object.freeze({ type: "uuid", required: true }),
      brief: Object.freeze({ type: "TaskBrief", required: true }),
      instructions: Object.freeze({ type: "string", required: true }),
    }),
    steps: Object.freeze([
      Object.freeze({
        id: "flow",
        steps: Object.freeze([
          Object.freeze({
            id: "brief",
            uses: "task.brief",
            with: Object.freeze({
              brief: "$input.brief",
              repositoryId: "$input.repositoryId",
            }),
          }),
          Object.freeze({
            id: "implement",
            needs: Object.freeze(["brief"]),
            uses: "harness.implement",
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              planArtifact: "$step.flow.brief.artifact.versionId",
              instructions: "$input.instructions",
            }),
          }),
          Object.freeze({
            id: "check",
            needs: Object.freeze(["implement"]),
            uses: "quality.check",
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              revision: "$step.flow.implement.headSha",
              checks: "$delivery.checkIds",
            }),
          }),
          Object.freeze({
            id: "review",
            needs: Object.freeze(["check"]),
            uses: "review.independent",
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              revision: "$step.flow.implement.headSha",
              evidence: "$step.flow.check.checkRunIds",
            }),
          }),
        ]),
      }),
      Object.freeze({
        id: "repair",
        needs: Object.freeze(["flow"]),
        repeat: Object.freeze({
          max: 2,
          seed: Object.freeze({
            currentCandidate: Object.freeze({
              headSha: "$step.flow.implement.headSha",
              baseSha: "$step.flow.check.baseSha",
              policyDigest: "$step.flow.check.policyDigest",
              checksPassed: "$step.flow.check.allRequired",
              blockingFindings: "$step.flow.review.blockingFindings",
              reviewId: "$step.flow.review.reviewId",
              findings: "$step.flow.review.findings",
              checkRunIds: "$step.flow.check.checkRunIds",
              failedCheckIds: "$step.flow.check.failedCheckIds",
            }),
          }),
          until:
            "$repeat.currentCandidate.blockingFindings == 0 && $repeat.currentCandidate.checksPassed == true",
          steps: Object.freeze([
            Object.freeze({
              id: "repair_implement",
              uses: "harness.repair",
              with: Object.freeze({
                repositoryId: "$input.repositoryId",
                revision: "$repeat.currentCandidate.headSha",
                // `$delivery` carries the repair input's own schemas, so the
                // read and the field it fills agree by construction.
                findings: "$delivery.blockingFindings",
                failedChecks: "$delivery.failedChecks",
              }),
            }),
            Object.freeze({
              id: "repair_check",
              needs: Object.freeze(["repair_implement"]),
              uses: "quality.check",
              with: Object.freeze({
                repositoryId: "$input.repositoryId",
                revision: "$step.repair.repair_implement.headSha",
                checks: "$delivery.checkIds",
              }),
            }),
            Object.freeze({
              id: "repair_review",
              needs: Object.freeze(["repair_check"]),
              uses: "review.independent",
              with: Object.freeze({
                repositoryId: "$input.repositoryId",
                revision: "$step.repair.repair_implement.headSha",
                evidence: "$step.repair.repair_check.checkRunIds",
              }),
            }),
          ]),
          outputs: Object.freeze({
            currentCandidate: Object.freeze({
              headSha: "$step.repair.repair_implement.headSha",
              baseSha: "$step.repair.repair_check.baseSha",
              policyDigest: "$step.repair.repair_check.policyDigest",
              checksPassed: "$step.repair.repair_check.allRequired",
              blockingFindings: "$step.repair.repair_review.blockingFindings",
              reviewId: "$step.repair.repair_review.reviewId",
              findings: "$step.repair.repair_review.findings",
              checkRunIds: "$step.repair.repair_check.checkRunIds",
              failedCheckIds: "$step.repair.repair_check.failedCheckIds",
            }),
          }),
        }),
      }),
    ]),
  });

/**
 * The fixed coding workflow with an independent review and a bounded repair
 * loop: brief, implement, then check and review the candidate, repairing it at
 * most a bounded number of times while required checks fail or the reviewer
 * reports blocking findings. `fixed-coding` is untouched beside it.
 */
export const FIXED_CODING_REVIEWED_PRESET: WorkflowPresetDefinition = Object
  .freeze({
    id: "fixed-coding-reviewed",
    revision: 2,
    slug: "preset:fixed-coding-reviewed",
    nameKey: "workflowPresets.fixedCodingReviewed.name",
    defaultBudgetLimitUsd: "12.00",
    digest: "4d58f2ae7bf98aa4fa7a51b2e087266e0e4c6985baa785eb2bdb985e4908b4b2",
    sourceYaml: [
      "apiVersion: bakery.dev/v1",
      "kind: workflow",
      "name: fixed-coding-reviewed",
      "description: Freeze the brief, implement it, then check, review and repair it a bounded number of times.",
      "inputs:",
      "  repositoryId: { type: uuid, required: true }",
      "  brief: { type: TaskBrief, required: true }",
      "  instructions: { type: string, required: true }",
      "steps:",
      "  - id: flow",
      "    steps:",
      "      - id: brief",
      "        uses: task.brief",
      "        with: { brief: $input.brief, repositoryId: $input.repositoryId }",
      "      - id: implement",
      "        needs: [brief]",
      "        uses: harness.implement",
      "        with: { repositoryId: $input.repositoryId, planArtifact: $step.flow.brief.artifact.versionId, instructions: $input.instructions }",
      "      - id: check",
      "        needs: [implement]",
      "        uses: quality.check",
      "        with: { repositoryId: $input.repositoryId, revision: $step.flow.implement.headSha, checks: $delivery.checkIds }",
      "      - id: review",
      "        needs: [check]",
      "        uses: review.independent",
      "        with: { repositoryId: $input.repositoryId, revision: $step.flow.implement.headSha, evidence: $step.flow.check.checkRunIds }",
      "  - id: repair",
      "    needs: [flow]",
      "    repeat:",
      "      max: 2",
      "      seed:",
      "        currentCandidate:",
      "          headSha: $step.flow.implement.headSha",
      "          baseSha: $step.flow.check.baseSha",
      "          policyDigest: $step.flow.check.policyDigest",
      "          checksPassed: $step.flow.check.allRequired",
      "          blockingFindings: $step.flow.review.blockingFindings",
      "          reviewId: $step.flow.review.reviewId",
      "          findings: $step.flow.review.findings",
      "          checkRunIds: $step.flow.check.checkRunIds",
      "          failedCheckIds: $step.flow.check.failedCheckIds",
      "      until: $repeat.currentCandidate.blockingFindings == 0 && $repeat.currentCandidate.checksPassed == true",
      "      steps:",
      "        - id: repair_implement",
      "          uses: harness.repair",
      "          with: { repositoryId: $input.repositoryId, revision: $repeat.currentCandidate.headSha, findings: $delivery.blockingFindings, failedChecks: $delivery.failedChecks }",
      "        - id: repair_check",
      "          needs: [repair_implement]",
      "          uses: quality.check",
      "          with: { repositoryId: $input.repositoryId, revision: $step.repair.repair_implement.headSha, checks: $delivery.checkIds }",
      "        - id: repair_review",
      "          needs: [repair_check]",
      "          uses: review.independent",
      "          with: { repositoryId: $input.repositoryId, revision: $step.repair.repair_implement.headSha, evidence: $step.repair.repair_check.checkRunIds }",
      "      outputs:",
      "        currentCandidate:",
      "          headSha: $step.repair.repair_implement.headSha",
      "          baseSha: $step.repair.repair_check.baseSha",
      "          policyDigest: $step.repair.repair_check.policyDigest",
      "          checksPassed: $step.repair.repair_check.allRequired",
      "          blockingFindings: $step.repair.repair_review.blockingFindings",
      "          reviewId: $step.repair.repair_review.reviewId",
      "          findings: $step.repair.repair_review.findings",
      "          checkRunIds: $step.repair.repair_check.checkRunIds",
      "          failedCheckIds: $step.repair.repair_check.failedCheckIds",
    ].join("\n"),
    spec: FIXED_CODING_REVIEWED_DEFINITION,
    stages: FIXED_CODING_STAGES,
  });

export const REVIEW_PULL_REQUEST_DEFINITION: WorkflowPresetDocument = Object
  .freeze({
    apiVersion: "bakery.dev/v1" as const,
    kind: "workflow" as const,
    name: "review-pull-request",
    description:
      "Check out the head of an open pull request, review it independently and post the findings as a pull request review. Nothing is implemented, pushed or opened.",
    inputs: Object.freeze({
      repositoryId: Object.freeze({ type: "uuid", required: true }),
      pullRequest: Object.freeze({ type: "string", required: true }),
    }),
    steps: Object.freeze([
      Object.freeze({
        id: "flow",
        steps: Object.freeze([
          Object.freeze({
            id: "checkout",
            uses: "delivery.checkout_pull_request",
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              pullRequest: "$input.pullRequest",
            }),
          }),
          Object.freeze({
            id: "review",
            needs: Object.freeze(["checkout"]),
            uses: "review.independent",
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              revision: "$step.flow.checkout.headSha",
            }),
          }),
          Object.freeze({
            id: "post",
            needs: Object.freeze(["review"]),
            uses: "delivery.post_pull_request_review",
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              number: "$step.flow.checkout.number",
              headSha: "$step.flow.checkout.headSha",
              findings: "$step.flow.review.findings",
            }),
            effectKey: Object.freeze([
              "review",
              "$task.id",
              "$step.flow.checkout.headSha",
            ]),
          }),
        ]),
      }),
    ]),
  });

export const REVIEW_PULL_REQUEST_PRESET: WorkflowPresetDefinition = Object
  .freeze({
    id: "review-pull-request",
    revision: 1,
    slug: "preset:review-pull-request",
    nameKey: "workflowPresets.reviewPullRequest.name",
    defaultBudgetLimitUsd: "6.00",
    digest: await sha256Hex(canonicalJson(REVIEW_PULL_REQUEST_DEFINITION)),
    sourceYaml: [
      "apiVersion: bakery.dev/v1",
      "kind: workflow",
      "name: review-pull-request",
      "description: Check out the head of an open pull request, review it independently and post the findings as a pull request review. Nothing is implemented, pushed or opened.",
      "inputs:",
      "  repositoryId: { type: uuid, required: true }",
      "  pullRequest: { type: string, required: true }",
      "steps:",
      "  - id: flow",
      "    steps:",
      "      - id: checkout",
      "        uses: delivery.checkout_pull_request",
      "        with: { repositoryId: $input.repositoryId, pullRequest: $input.pullRequest }",
      "      - id: review",
      "        needs: [checkout]",
      "        uses: review.independent",
      "        with: { repositoryId: $input.repositoryId, revision: $step.flow.checkout.headSha }",
      "      - id: post",
      "        needs: [review]",
      "        uses: delivery.post_pull_request_review",
      "        with: { repositoryId: $input.repositoryId, number: $step.flow.checkout.number, headSha: $step.flow.checkout.headSha, findings: $step.flow.review.findings }",
      "        effectKey: [review, $task.id, $step.flow.checkout.headSha]",
      "",
    ].join("\n"),
    spec: REVIEW_PULL_REQUEST_DEFINITION,
    stages: Object.freeze([]),
  });

const DELIVER_PRESET_DIGESTS: Readonly<Record<DeliverTemplateId, string>> =
  Object.freeze({
    "deliver-oneshot":
      "e938770622c9ad9436b804b5666d42aba140eb110e568cdb7dc6a3fa14026d91",
    "deliver-lean":
      "f8a06a21ea086dd709c20da699c1a4bd91d9aa764f01d1eeeaf63f32fee9997a",
    "deliver-full":
      "4b633596e26378c921cfce1431d496b74d5a53411b0a81d35179990ee3f8e80e",
    "deliver-prd":
      "db3794de4e4411b7eabc21260b229ed6e3e58e53c15e7399f3fd81b51c7d4d52",
  });

const DELIVER_NAME_KEYS: Readonly<Record<DeliverTemplateId, string>> = Object
  .freeze({
    "deliver-oneshot": "workflowPresets.deliverOneshot.name",
    "deliver-lean": "workflowPresets.deliverLean.name",
    "deliver-full": "workflowPresets.deliverFull.name",
    "deliver-prd": "workflowPresets.deliverPrd.name",
  });

function deliverPreset(id: DeliverTemplateId): WorkflowPresetDefinition {
  const spec = deliverTemplateDefinition(id);
  return Object.freeze({
    id,
    revision: 28,
    slug: `preset:${id}`,
    nameKey: DELIVER_NAME_KEYS[id],
    defaultBudgetLimitUsd: "60.00",
    digest: DELIVER_PRESET_DIGESTS[id],
    sourceYaml: JSON.stringify(spec, null, 2),
    spec,
    stages: Object.freeze([]),
  });
}

function contentFactoryPreset(): WorkflowPresetDefinition {
  return Object.freeze({
    id: "content-factory",
    revision: 4,
    slug: "preset:content-factory",
    nameKey: "workflowPresets.contentFactory.name",
    defaultBudgetLimitUsd: "10.00",
    digest: "6f6bd5e023e1810e216254c4fa4b6d29a7a734069ac3f48d2e9ca7c58f78be81",
    sourceYaml: JSON.stringify(CONTENT_FACTORY_DEFINITION, null, 2),
    spec: CONTENT_FACTORY_DEFINITION,
    stages: Object.freeze([]),
  });
}

function videoFactoryPreset(): WorkflowPresetDefinition {
  return Object.freeze({
    id: "video-factory",
    revision: 2,
    slug: "preset:video-factory",
    nameKey: "workflowPresets.videoFactory.name",
    defaultBudgetLimitUsd: "20.00",
    digest: "3c03160440e5bc745096a5fc6ec1118f117d4a186aa532905fc27a937498f45a",
    sourceYaml: JSON.stringify(VIDEO_FACTORY_DEFINITION, null, 2),
    spec: VIDEO_FACTORY_DEFINITION,
    stages: Object.freeze([]),
    media: VIDEO_FACTORY_MEDIA_READ,
  });
}

export const WORKFLOW_PRESETS: readonly WorkflowPresetDefinition[] = Object
  .freeze([
    FIXED_CODING_PRESET,
    FIXED_CODING_REVIEWED_PRESET,
    REVIEW_PULL_REQUEST_PRESET,
    ...DELIVER_TEMPLATE_IDS.map(deliverPreset),
    contentFactoryPreset(),
    videoFactoryPreset(),
  ]);

export function workflowPresetById(
  id: string,
): WorkflowPresetDefinition | undefined {
  return WORKFLOW_PRESETS.find((preset) => preset.id === id);
}
