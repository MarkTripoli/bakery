/**
 * The reviewed coding workflow as a compiled plan (#397): the same brief,
 * implement, check and review of the `fixed-coding-reviewed` preset, with the
 * repair as a `repeat` the plan itself runs and bounds. The step inputs read
 * `$delivery.*` exactly as the preset's do, so a flat run and a plan run name
 * the same evidence in the same words.
 *
 * Step keys of a run of this plan: `brief`, `implement`, `check`, `review`,
 * then, per repair round N, `repair@N.repair_implement`,
 * `repair@N.repair_check`, `repair@N.repair_review` and
 * `repair@N.candidate_evidence` (a projection the engine completes itself);
 * every row is stored at iteration 0.
 */

import { UNVERIFIED_STOP_SENTENCE } from "../../../packages/contracts/src/review-evidence.ts";

/** The stored key of a loop step in a plan run, for the flat world's names. */
export function planStepKey(
  logical: "brief" | "implement" | "repair" | "check" | "review",
  iteration: number,
  phase = 0,
): string {
  if (phase > 0 && logical !== "brief") {
    return `each@${phase}.${planStepKey(logical, iteration)}`;
  }
  if (iteration === 0 && logical !== "repair") return logical;
  const inner = {
    brief: "brief",
    implement: "implement",
    repair: "repair_implement",
    check: "repair_check",
    review: "repair_review",
  }[logical];
  return `repair@${iteration}.${inner}`;
}

/** The document, bound to one agent per model action, repairing at most `repairs` times. */
const PHASES = [
  { number: 1, total: 2, title: "Retry uploads" },
  { number: 2, total: 2, title: "Show retries" },
];

function inPhases(document: ReturnType<typeof flatPlanDocument>) {
  const [brief, ...built] = document.steps;
  const scoped = JSON.parse(
    JSON.stringify(built).replaceAll(
      /\$step\.(implement|check|review|repair)\b/g,
      "$$step.each.$1",
    ),
  ) as Array<{ id: string; needs?: string[]; with?: object }>;
  const [implement, ...rest] = scoped;
  return {
    ...document,
    steps: [brief, {
      id: "each",
      needs: ["brief"],
      forEach: {
        items: PHASES,
        max: PHASES.length,
        as: "phase",
        steps: [
          {
            ...implement,
            needs: undefined,
            with: { ...implement.with, phase: "$each.phase" },
          },
          ...rest,
        ],
      },
    }],
  };
}

const DOCUMENT_OUTPUTS: Readonly<
  Record<string, ReadonlyArray<{ name: string; kind: string }>>
> = {
  "review.independent": [{ name: "review", kind: "bakery-review-record" }],
  "harness.repair": [{ name: "fix_report", kind: "bakery-repair-receipt" }],
};

function writingDocuments<T>(document: T): T {
  return JSON.parse(
    JSON.stringify(document),
    (_key, node) =>
      DOCUMENT_OUTPUTS[node?.uses] === undefined
        ? node
        : { ...node, outputs: DOCUMENT_OUTPUTS[node.uses] },
  );
}

function verifyingTheCandidate(
  document: ReturnType<typeof flatPlanDocument>,
) {
  const verification = {
    id: "verification",
    needs: ["repair"],
    uses: "agent.freeform",
    role: "reviewer",
    outputs: [{ name: "verification", kind: "bakery-verification" }],
    with: {
      repositoryId: "$input.repositoryId",
      revision: "$delivery.headSha",
      prompt: "Check the built work.",
      maxTurns: 3,
      timeout: "PT5M",
      maxCostUsd: 1,
      allowedTools: ["read"],
    },
  };
  return {
    ...document,
    steps: [...document.steps, verification] as typeof document.steps,
  };
}

const VERIFIED = "$step.verification.outputs.verification";
const REVERIFIED = "$step.verification_fix.verify_the_fix.outputs.verification";

function repairingTheVerification(
  document: ReturnType<typeof flatPlanDocument>,
) {
  const verified = verifyingTheCandidate(document);
  const [verification] = verified.steps.slice(-1) as Array<
    { with: Record<string, unknown> }
  >;
  const candidate = (verification: string) => ({
    headSha: "$delivery.headSha",
    status: `${verification}.facts.status`,
    verification,
  });
  const repair = {
    id: "verification_fix",
    needs: ["verification"],
    repeat: {
      max: 2,
      seed: { currentCandidate: candidate(VERIFIED) },
      until: '$repeat.currentCandidate.status != "changes"',
      steps: [{
        ...verification,
        id: "verify_the_fix",
        needs: undefined,
        with: { ...verification.with, prompt: "Check the fixed work." },
      }],
      outputs: { currentCandidate: candidate(REVERIFIED) },
    },
  };
  const result = {
    id: "verification_result",
    needs: ["verification_fix"],
    branch: {
      when: '$step.verification_fix.currentCandidate.status == "changes"',
      then: [{
        id: "stop_on_failed_verification",
        uses: "workflow.stop",
        with: { outcome: "needs_human", reason: UNVERIFIED_STOP_SENTENCE },
      }],
      else: [],
    },
  };
  return {
    ...verified,
    steps: [...verified.steps, repair, result] as typeof document.steps,
  };
}

function describingThePullRequest(
  document: ReturnType<typeof flatPlanDocument>,
) {
  const description = {
    id: "pr_description",
    needs: ["repair"],
    uses: "agent.freeform",
    outputs: [{ name: "pr_description", kind: "bakery-pr-description" }],
    with: {
      repositoryId: "$input.repositoryId",
      revision: "$delivery.headSha",
      prompt: "Describe the pull request.",
      maxTurns: 3,
      timeout: "PT5M",
      maxCostUsd: 1,
      allowedTools: ["read"],
    },
  };
  return {
    ...document,
    steps: [...document.steps, description] as typeof document.steps,
  };
}

function stoppingOnTheRuling(
  document: ReturnType<typeof flatPlanDocument>,
) {
  const candidate = (implement: string, check: string, review: string) => ({
    headSha: `${implement}.headSha`,
    baseSha: `${check}.baseSha`,
    policyDigest: `${check}.policyDigest`,
    checksPassed: `${check}.allRequired`,
    blockingFindings: `${review}.blockingFindings`,
    decision: `${review}.decision.decision`,
    reason: `${review}.decision.reason`,
    reviewId: `${review}.reviewId`,
    findings: `${review}.findings`,
    checkRunIds: `${check}.checkRunIds`,
    failedCheckIds: `${check}.failedCheckIds`,
  });
  const steps = document.steps.map((step) =>
    step.repeat === undefined ? step : {
      ...step,
      repeat: {
        ...step.repeat,
        seed: {
          currentCandidate: candidate(
            "$step.implement",
            "$step.check",
            "$step.review",
          ),
        },
        until:
          '$repeat.currentCandidate.decision != "repair" && $repeat.currentCandidate.reason != "repair_cycles_exhausted"',
        steps: step.repeat.steps.filter(({ id }) =>
          id !== "candidate_evidence"
        ),
        outputs: {
          currentCandidate: candidate(
            "$step.repair.repair_implement",
            "$step.repair.repair_check",
            "$step.repair.repair_review",
          ),
        },
      },
    }
  );
  const ruling = {
    id: "ruling",
    needs: ["repair"],
    branch: {
      when: '$step.repair.currentCandidate.decision != "proceed"',
      then: [{
        id: "stop",
        uses: "workflow.stop",
        with: {
          outcome: "from_decision",
          reason: "$step.repair.currentCandidate.reason",
        },
      }],
      else: [],
    },
  };
  return { ...document, steps: [...steps, ruling] as typeof document.steps };
}

export function reviewedPlanDocument(
  options: Parameters<typeof flatPlanDocument>[0] & {
    readonly ruling?: boolean;
    readonly phases?: boolean;
    readonly documents?: boolean;
    readonly verification?: boolean;
    readonly verificationRepair?: boolean;
    readonly description?: boolean;
  },
) {
  const flat = flatPlanDocument(options);
  const ruled = options.ruling === true ? stoppingOnTheRuling(flat) : flat;
  const checked = options.verificationRepair === true
    ? repairingTheVerification(ruled)
    : options.verification === true
    ? verifyingTheCandidate(ruled)
    : ruled;
  const verified = options.description === true
    ? describingThePullRequest(checked)
    : checked;
  const document = options.documents === true
    ? writingDocuments(verified)
    : verified;
  return options.phases === true ? inPhases(document) : document;
}

function flatPlanDocument(options: {
  readonly name: string;
  readonly agents: Readonly<Record<string, string>>;
  readonly repairs: number;
  readonly limits?: {
    readonly wallClock?: string;
    readonly maxCostUsd?: number;
  };
}) {
  return {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: options.name,
    description: "The reviewed coding workflow as a compiled plan.",
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    agents: options.agents,
    inputs: {
      repositoryId: { type: "uuid", required: true },
      brief: { type: "TaskBrief", required: true },
      instructions: { type: "string", required: true },
    },
    steps: [
      {
        id: "brief",
        uses: "task.brief",
        with: { brief: "$input.brief", repositoryId: "$input.repositoryId" },
      },
      {
        id: "implement",
        needs: ["brief"],
        uses: "harness.implement",
        with: {
          repositoryId: "$input.repositoryId",
          planArtifact: "$step.brief.artifact.versionId",
          instructions: "$input.instructions",
        },
      },
      {
        id: "check",
        needs: ["implement"],
        uses: "quality.check",
        with: {
          repositoryId: "$input.repositoryId",
          revision: "$delivery.headSha",
          checks: "$delivery.checkIds",
        },
      },
      {
        id: "review",
        needs: ["check"],
        uses: "review.independent",
        with: {
          repositoryId: "$input.repositoryId",
          revision: "$delivery.headSha",
          evidence: "$step.check.checkRunIds",
        },
      },
      {
        id: "repair",
        needs: ["review"],
        repeat: {
          max: options.repairs,
          seed: {
            currentCandidate: {
              headSha: "$step.implement.headSha",
              baseSha: "$step.check.baseSha",
              policyDigest: "$step.check.policyDigest",
              checksPassed: "$step.check.allRequired",
              blockingFindings: "$step.review.blockingFindings",
              reviewId: "$step.review.reviewId",
              findings: "$step.review.findings",
              checkRunIds: "$step.check.checkRunIds",
              failedCheckIds: "$step.check.failedCheckIds",
            },
          },
          until:
            "$repeat.currentCandidate.blockingFindings == 0 && $repeat.currentCandidate.checksPassed == true",
          steps: [
            {
              id: "repair_implement",
              uses: "harness.repair",
              with: {
                repositoryId: "$input.repositoryId",
                revision: "$delivery.headSha",
                findings: "$delivery.blockingFindings",
                failedChecks: "$delivery.failedChecks",
              },
            },
            {
              id: "repair_check",
              needs: ["repair_implement"],
              uses: "quality.check",
              with: {
                repositoryId: "$input.repositoryId",
                revision: "$delivery.headSha",
                checks: "$delivery.checkIds",
              },
            },
            {
              id: "repair_review",
              needs: ["repair_check"],
              uses: "review.independent",
              with: {
                repositoryId: "$input.repositoryId",
                revision: "$delivery.headSha",
                evidence: "$step.repair.repair_check.checkRunIds",
              },
            },
            {
              id: "candidate_evidence",
              needs: ["repair_review"],
              uses: "delivery.candidate_evidence",
              with: {
                headSha: "$step.repair.repair_implement.headSha",
                baseSha: "$step.repair.repair_check.baseSha",
                policyDigest: "$step.repair.repair_check.policyDigest",
                checksPassed: "$step.repair.repair_check.allRequired",
                blockingFindings: "$step.repair.repair_review.blockingFindings",
                reviewId: "$step.repair.repair_review.reviewId",
                findings: "$step.repair.repair_review.findings",
                checkRunIds: "$step.repair.repair_check.checkRunIds",
                failedCheckIds: "$step.repair.repair_check.failedCheckIds",
              },
            },
          ],
          outputs: { currentCandidate: "$step.repair.candidate_evidence" },
        },
      },
    ],
  };
}
