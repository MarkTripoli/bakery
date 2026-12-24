import { FREEFORM_READ_ONLY_TOOLS } from "./freeform-tools.ts";
import {
  MAX_DOCUMENT_PHASES,
  PUBLISH_WITHOUT_ASKING_RULE,
  PULL_REQUEST_EVIDENCE_RULE,
  PULL_REQUEST_TITLE_LINE_RULE,
  VERDICT_LINE_RULE,
} from "./artifact-kinds.ts";
import { FROM_DECISION_STOP_OUTCOME } from "./human-approval.ts";
import {
  FAILED_MERGE_CHECK_STOP_SENTENCE,
  reviewStopSentence,
  revisionStopSentence,
  UNBUILT_PHASE_STOP_SENTENCE,
  UNVERIFIED_STOP_SENTENCE,
  VERIFICATION_SLOT,
} from "./review-evidence.ts";
import type { WorkflowPresetDocument } from "./workflow-presets.ts";

type Json = Readonly<Record<string, unknown>>;

export const DELIVER_TEMPLATE_IDS = Object.freeze(
  [
    "deliver-oneshot",
    "deliver-lean",
    "deliver-full",
    "deliver-prd",
  ] as const,
);
export type DeliverTemplateId = typeof DELIVER_TEMPLATE_IDS[number];

export const FIX_LOOP_MAX_TRIES = 7;
export const FIX_LOOP_ALLOWED_TRIES = 3;

export const DELIVER_TEMPLATE_AUDIT_GAPS: readonly Readonly<
  { construct: string; design: string; stand_in: string }
>[] = Object.freeze([
  {
    construct: "call of a shared workflow",
    design: "G14",
    stand_in:
      "the build and finish steps are built once in code and inlined into each variant at publish; a test pins them identical",
  },
  {
    construct: "skills on a step",
    design: "G13",
    stand_in:
      "each step carries its instructions inline, because a step's skills are per-organization version ids that a code-owned digest cannot hold",
  },
]);

const PHASE_HEADINGS =
  'Start each phase with a heading written "## Phase 1: Title", numbered from 1 with no gaps, at most twelve phases.';

export const FOLLOW_WHOLE_DESCRIPTION_RULE =
  "The whole task description is the request, including notes added after the first text. Follow every instruction in it, such as style rules. If the plan leaves out any part of the description, add a section headed `## Set aside` before the phases that quotes or names each part set aside and gives the reason. If nothing is set aside, say so in one line.";

export const ATTACHED_REFERENCES_RULE =
  "Files the person attached to the task, such as design images and reference documents, are among your inputs; CONTEXT.md lists them as attachment slots. Open each one, images included, and read every file of an attached folder. If anything was attached, add a section headed `## References` before the phases that names each attached file you used and what you took from it. If nothing was attached, leave that section out.";

const RUN_DECISIONS = Object.freeze(["decisions", "$run.decisions"] as const);

export const DELIVER_OUTPUT_KINDS = Object.freeze(
  {
    questions: "bakery-research-questions",
    research: "bakery-research",
    design: "bakery-design-discussion",
    outline: "bakery-structure-outline",
    plan: "bakery-plan",
    prd: "bakery-prd",
    tdd: "bakery-tdd",
    review: "bakery-review-record",
    fix_report: "bakery-repair-receipt",
    verification: "bakery-verification",
    pr_description: "bakery-pr-description-repository-rules",
  } as const,
);
type DeliverOutput = keyof typeof DELIVER_OUTPUT_KINDS;

function writer(
  id: string,
  needs: readonly string[],
  prompt: string,
  from: readonly (readonly [name: string, ref: string])[],
  output: DeliverOutput,
  budget: { maxTurns: number; timeout: string; maxCostUsd: number },
  role: "writer" | "reviewer" = "writer",
  reads: Json = {},
): Json {
  const readsRepository = reads.repositoryId !== undefined;
  const written = readsRepository && role === "writer"
    ? `${prompt} ${REPOSITORY_READ_RULE}`
    : prompt;
  return Object.freeze({
    id,
    needs: Object.freeze([...needs]),
    uses: "agent.freeform",
    role,
    inputs: stepInputs([...from, RUN_DECISIONS]),
    outputs: stepOutput(output),
    with: Object.freeze({
      prompt: role === "reviewer" ? `${written} ${VERDICT_LINE_RULE}` : written,
      ...reads,
      ...budget,
      allowedTools: FREEFORM_READ_ONLY_TOOLS,
    }),
  });
}

const REPOSITORY_READ_RULE =
  "The task repository at the run base commit is your current working directory: list and read its files, and cite only paths you have seen there. If you cannot read it, stop and say the repository is not readable instead of guessing paths.";

const BASE_CHECKOUT: Json = Object.freeze({
  repositoryId: "$input.repositoryId",
});
const CANDIDATE_CHECKOUT: Json = Object.freeze({
  repositoryId: "$input.repositoryId",
  revision: "$delivery.headSha",
});
const VERIFIER_CHECKOUT: Json = Object.freeze({
  ...CANDIDATE_CHECKOUT,
  baseRevision: "$delivery.baseSha",
});

const BRIEF_REF = "$step.brief.artifact.versionId";
const artifactOf = (id: string) => `$step.${id}.outputs.${id}`;

export const OUTLINED_CHANGE_OFFER_PROMPT =
  "This plan has more than one phase, and Deliver: small change builds one. Approve to continue as Deliver: outlined change (deliver-lean) and build every phase of this plan in this run, or reject to stop the run.";
export const OUTLINED_CHANGE_OFFER_CONTINUE = "Continue as outlined change";
export const OUTLINED_CHANGE_OFFER_STOP = "Stop the run";

export const OUTLINED_CHANGE_OFFER_STEP = "plan_size.offer_outlined_change";

function onePhaseOnly(planStep: string): Json {
  return Object.freeze({
    id: "plan_size",
    needs: Object.freeze([planStep]),
    branch: Object.freeze({
      when: `${artifactOf(planStep)}.facts.phaseCount > 1`,
      then: Object.freeze([
        Object.freeze({
          id: "offer_outlined_change",
          name: "Offer Deliver: outlined change",
          description:
            "Asks whether to build every phase of this plan, as Deliver: outlined change does, when the plan has more than one phase. Stopping the run ends it.",
          uses: "human.approval",
          with: Object.freeze({
            prompt: OUTLINED_CHANGE_OFFER_PROMPT,
            approveLabel: OUTLINED_CHANGE_OFFER_CONTINUE,
            rejectLabel: OUTLINED_CHANGE_OFFER_STOP,
            allowRequestChanges: false,
          }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

function reviewVerdict(review: string, subject: "outline" | "plan"): Json {
  return Object.freeze({
    id: `${review}_verdict`,
    needs: Object.freeze([review]),
    branch: Object.freeze({
      when:
        `$input.gates == "none" && $step.${review}.outputs.review.facts.status == "changes"`,
      then: Object.freeze([
        Object.freeze({
          id: `stop_on_${subject}_review`,
          name: `Check the ${subject} review`,
          description:
            `Stops the run before the build when the ${subject} review asks for changes and plan sign-off is off.`,
          uses: "workflow.stop",
          with: Object.freeze({
            outcome: "needs_human",
            reason: reviewStopSentence(subject),
          }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

function signoff(id: string, needs: readonly string[], prompt: string): Json {
  return Object.freeze({
    id,
    needs: Object.freeze([...needs]),
    branch: Object.freeze({
      when: '$input.gates == "plan"',
      then: Object.freeze([
        Object.freeze({
          id: "approve",
          uses: "human.approval",
          with: Object.freeze({ prompt }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

export const PLAN_REVISION_MAX_ROUNDS = 3;

type Revision = Readonly<{
  planStep: string;
  subject: "plan" | "outline";
  rule: string;
}>;

function revisableSignoff(
  id: string,
  needs: readonly string[],
  prompt: string,
  revision: Revision,
): Json {
  const group = `$step.${id}`;
  const revise = `${group}.revise`;
  const { planStep, subject, rule } = revision;
  const rewritten = `${revise}.rewrite.outputs.${planStep}`;
  return Object.freeze({
    id,
    needs: Object.freeze([...needs]),
    branch: Object.freeze({
      when: '$input.gates == "plan"',
      then: Object.freeze([
        Object.freeze({
          id: "approve",
          uses: "human.approval",
          with: Object.freeze({ prompt, onRequestChanges: "continue" }),
        }),
        Object.freeze({
          id: "revise",
          name: `Redo the ${subject}`,
          description:
            `When a person asks for changes, writes the ${subject} again from their note and asks for approval again.`,
          needs: Object.freeze(["approve"]),
          repeat: Object.freeze({
            max: PLAN_REVISION_MAX_ROUNDS,
            seed: Object.freeze({
              currentCandidate: Object.freeze({
                decision: `${group}.approve.decision`,
                note: `${group}.approve.note`,
                plan: artifactOf(planStep),
              }),
            }),
            until: '$repeat.currentCandidate.decision != "request_changes"',
            steps: Object.freeze([
              Object.freeze({
                ...writer(
                  "rewrite",
                  [],
                  `Write the ${subject} again. The latest request_changes entry in the run decisions holds the note from the person who asked for changes; earlier notes are there too, so keep what they asked for. Start from the current ${subject} and change what the notes ask for. ${rule}${PHASE_HEADINGS} ${FOLLOW_WHOLE_DESCRIPTION_RULE} ${ATTACHED_REFERENCES_RULE}`,
                  [
                    ["brief", BRIEF_REF],
                    [planStep, "$repeat.currentCandidate.plan"],
                  ],
                  planStep as DeliverOutput,
                  PLAN_BUDGET,
                  "writer",
                  BASE_CHECKOUT,
                ),
                name: `Write the ${subject} again`,
                description:
                  `Writes the ${subject} again from the note of the person who asked for changes.`,
              }),
              Object.freeze({
                id: "approve_again",
                name: `Approve the new ${subject}`,
                description:
                  `Waits for a person to approve the ${subject} that was written again. Skipped if the run was started without waiting for approval.`,
                needs: Object.freeze(["rewrite"]),
                uses: "human.approval",
                with: Object.freeze({ prompt, onRequestChanges: "continue" }),
              }),
            ]),
            outputs: Object.freeze({
              currentCandidate: Object.freeze({
                decision: `${revise}.approve_again.decision`,
                note: `${revise}.approve_again.note`,
                plan: rewritten,
              }),
            }),
          }),
        }),
        Object.freeze({
          id: "unapproved",
          name: `Stop without an approved ${subject}`,
          description:
            `Ends the run when the ${subject} was sent back every time it was allowed.`,
          needs: Object.freeze(["revise"]),
          if: `${revise}.currentCandidate.decision == "request_changes"`,
          uses: "workflow.stop",
          with: Object.freeze({
            outcome: "needs_human",
            reason: revisionStopSentence(subject),
          }),
        }),
      ]),
      else: Object.freeze([]),
      outputs: Object.freeze({
        document: Object.freeze({
          then: `${revise}.currentCandidate.plan`,
          else: artifactOf(planStep),
        }),
      }),
    }),
  });
}

const PLAN_BUDGET = { maxTurns: 40, timeout: "30m", maxCostUsd: 4 } as const;
const RESEARCH_BUDGET = {
  maxTurns: 50,
  timeout: "45m",
  maxCostUsd: 5,
} as const;
const REVIEW_BUDGET = { maxTurns: 40, timeout: "30m", maxCostUsd: 4 } as const;

function prefix(id: DeliverTemplateId): { steps: Json[]; plan: string } {
  const questions = writer(
    "questions",
    ["brief"],
    "Draft neutral research questions about the change; do not describe the change itself.",
    [["brief", BRIEF_REF]],
    "questions",
    { maxTurns: 30, timeout: "20m", maxCostUsd: 2 },
  );
  const research = (needs: string, from: string) =>
    writer(
      "research",
      [needs],
      "Answer the research questions about the current code, with file and line citations.",
      [["questions", from]],
      "research",
      RESEARCH_BUDGET,
      "writer",
      BASE_CHECKOUT,
    );
  switch (id) {
    case "deliver-oneshot":
      return {
        plan: "plan",
        steps: [
          writer(
            "plan",
            ["brief"],
            `Turn the brief's acceptance criteria into an implementation plan with exactly one phase. If the change needs more than one phase, write each phase it needs under its own heading and say so plainly at the top. ${PHASE_HEADINGS} ${PUBLISH_WITHOUT_ASKING_RULE} ${FOLLOW_WHOLE_DESCRIPTION_RULE} ${ATTACHED_REFERENCES_RULE}`,
            [["brief", BRIEF_REF]],
            "plan",
            PLAN_BUDGET,
            "writer",
            BASE_CHECKOUT,
          ),
          onePhaseOnly("plan"),
          revisableSignoff(
            "plan_signoff",
            ["plan_size"],
            "Approve the plan before the build starts.",
            {
              planStep: "plan",
              subject: "plan",
              rule: "Keep it to exactly one phase. ",
            },
          ),
        ],
      };
    case "deliver-lean":
      return {
        plan: "outline",
        steps: [
          questions,
          research("questions", artifactOf("questions")),
          writer(
            "outline",
            ["research"],
            `Write a phased structure outline for the change from the brief and the research. ${PHASE_HEADINGS} ${PUBLISH_WITHOUT_ASKING_RULE} ${FOLLOW_WHOLE_DESCRIPTION_RULE} ${ATTACHED_REFERENCES_RULE}`,
            [["brief", BRIEF_REF], ["research", artifactOf("research")]],
            "outline",
            PLAN_BUDGET,
            "writer",
            BASE_CHECKOUT,
          ),
          writer(
            "outline_review",
            ["outline"],
            "Review the outline against the brief and the code. List every blocking finding.",
            [["brief", BRIEF_REF], ["outline", artifactOf("outline")]],
            "review",
            REVIEW_BUDGET,
            "reviewer",
            BASE_CHECKOUT,
          ),
          reviewVerdict("outline_review", "outline"),
          revisableSignoff(
            "outline_signoff",
            ["outline_review_verdict"],
            "Approve the outline before the build starts.",
            { planStep: "outline", subject: "outline", rule: "" },
          ),
        ],
      };
    case "deliver-full":
      return {
        plan: "plan",
        steps: [
          questions,
          research("questions", artifactOf("questions")),
          writer(
            "design",
            ["research"],
            "Write the design discussion: current behavior, desired behavior, options and a recommendation.",
            [["brief", BRIEF_REF], ["research", artifactOf("research")]],
            "design",
            PLAN_BUDGET,
          ),
          signoff(
            "design_signoff",
            ["design"],
            "Approve the design before it is planned.",
          ),
          writer(
            "outline",
            ["design_signoff"],
            `Write the phased structure outline from the approved design. ${PHASE_HEADINGS}`,
            [["brief", BRIEF_REF], ["design", artifactOf("design")]],
            "outline",
            PLAN_BUDGET,
            "writer",
            BASE_CHECKOUT,
          ),
          writer(
            "plan",
            ["outline"],
            `Write the phased implementation plan with the files and checks of each phase. ${PHASE_HEADINGS} ${PUBLISH_WITHOUT_ASKING_RULE} ${FOLLOW_WHOLE_DESCRIPTION_RULE} ${ATTACHED_REFERENCES_RULE}`,
            [["brief", BRIEF_REF], ["outline", artifactOf("outline")], [
              "design",
              artifactOf("design"),
            ]],
            "plan",
            RESEARCH_BUDGET,
            "writer",
            BASE_CHECKOUT,
          ),
          writer(
            "plan_review",
            ["plan"],
            "Review the plan against the brief and the code. List every blocking finding.",
            [["brief", BRIEF_REF], ["plan", artifactOf("plan")]],
            "review",
            REVIEW_BUDGET,
            "reviewer",
            BASE_CHECKOUT,
          ),
          reviewVerdict("plan_review", "plan"),
          revisableSignoff(
            "plan_signoff",
            ["plan_review_verdict"],
            "Approve the plan before the build starts.",
            { planStep: "plan", subject: "plan", rule: "" },
          ),
        ],
      };
    case "deliver-prd":
      return {
        plan: "plan",
        steps: [
          writer(
            "research",
            ["brief"],
            "Research the current code the requirements will touch, with file and line citations.",
            [["brief", BRIEF_REF]],
            "research",
            RESEARCH_BUDGET,
            "writer",
            BASE_CHECKOUT,
          ),
          writer(
            "prd",
            ["research"],
            "Write the requirements: the problem, success measures, behavior statements and what is out of scope.",
            [["brief", BRIEF_REF], ["research", artifactOf("research")]],
            "prd",
            PLAN_BUDGET,
          ),
          signoff(
            "prd_signoff",
            ["prd"],
            "Approve the requirements before the technical design.",
          ),
          writer(
            "tdd",
            ["prd_signoff"],
            "Write the technical design from the approved requirements.",
            [["prd", artifactOf("prd")], ["research", artifactOf("research")]],
            "tdd",
            PLAN_BUDGET,
          ),
          signoff(
            "tdd_signoff",
            ["tdd"],
            "Approve the technical design before it is planned.",
          ),
          writer(
            "plan",
            ["tdd_signoff"],
            `Write the phased implementation plan from the technical design. ${PHASE_HEADINGS} ${PUBLISH_WITHOUT_ASKING_RULE} ${FOLLOW_WHOLE_DESCRIPTION_RULE} ${ATTACHED_REFERENCES_RULE}`,
            [["prd", artifactOf("prd")], ["tdd", artifactOf("tdd")]],
            "plan",
            RESEARCH_BUDGET,
            "writer",
            BASE_CHECKOUT,
          ),
          writer(
            "plan_review",
            ["plan"],
            "Review the plan against the requirements and the code. List every blocking finding.",
            [["prd", artifactOf("prd")], ["plan", artifactOf("plan")]],
            "review",
            REVIEW_BUDGET,
            "reviewer",
            BASE_CHECKOUT,
          ),
          reviewVerdict("plan_review", "plan"),
          revisableSignoff(
            "plan_signoff",
            ["plan_review_verdict"],
            "Approve the plan before the build starts.",
            { planStep: "plan", subject: "plan", rule: "" },
          ),
        ],
      };
  }
}

const PHASE_STEP = "$step.phases";
const FIX_STEP = "$step.phases.fix";

function candidate(
  head: string,
  check: string,
  review: string,
): Json {
  return Object.freeze({
    headSha: `${head}.headSha`,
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
}

function checked(
  id: string,
  name: string,
  built: string,
  head: string,
): Json {
  return Object.freeze({
    id,
    name,
    needs: Object.freeze([built]),
    uses: "quality.check",
    with: Object.freeze({
      repositoryId: "$input.repositoryId",
      revision: `${head}.headSha`,
      checks: "$delivery.checkIds",
    }),
  });
}

function stepInputs(
  from: readonly (readonly [name: string, ref: string])[],
): readonly Json[] {
  return Object.freeze(
    from.map(([name, ref]) => Object.freeze({ name, from: ref })),
  );
}

function stepOutput(output: DeliverOutput): readonly Json[] {
  return Object.freeze([
    Object.freeze({ name: output, kind: DELIVER_OUTPUT_KINDS[output] }),
  ]);
}

function reviewed(
  id: string,
  name: string,
  check: string,
  head: string,
  evidence: string,
  documents: readonly (readonly [name: string, ref: string])[],
  { perPhase = true }: { readonly perPhase?: boolean } = {},
): Json {
  return Object.freeze({
    id,
    name,
    needs: Object.freeze([check]),
    uses: "review.independent",
    inputs: stepInputs([...documents, RUN_DECISIONS]),
    outputs: stepOutput("review"),
    with: Object.freeze({
      repositoryId: "$input.repositoryId",
      revision: `${head}.headSha`,
      evidence: `${evidence}.checkRunIds`,
      ...(perPhase ? { phase: "$each.phase" } : {}),
    }),
  });
}

function reviewRuling(): Json {
  return Object.freeze({
    id: "phase_ruling",
    needs: Object.freeze(["fix"]),
    branch: Object.freeze({
      when: `${FIX_STEP}.currentCandidate.decision != "proceed"`,
      then: Object.freeze([
        Object.freeze({
          id: "stop_on_the_ruling",
          name: "Check the review result",
          timeout: "10m",
          description:
            "Stops the run when fixing ends and the review still doesn't pass the phase.",
          uses: "workflow.stop",
          with: Object.freeze({
            outcome: FROM_DECISION_STOP_OUTCOME,
            reason: `${FIX_STEP}.currentCandidate.reason`,
          }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

function buildPhase(planRef: string): Json[] {
  const built = `${PHASE_STEP}.build_the_phase`;
  const repaired = `${FIX_STEP}.fix_the_review_findings`;
  const documents = [
    ["brief", BRIEF_REF],
    ["plan", planRef],
  ] as const;
  return [
    Object.freeze({
      id: "build_the_phase",
      name: "Build the phase",
      uses: "harness.implement",
      inputs: stepInputs([...documents, RUN_DECISIONS]),
      with: Object.freeze({
        repositoryId: "$input.repositoryId",
        planArtifact: `${planRef}.versionId`,
        phase: "$each.phase",
      }),
    }),
    checked("check_the_phase", "Check the phase", "build_the_phase", built),
    reviewed(
      "review_the_phase",
      "Review the phase",
      "check_the_phase",
      built,
      `${PHASE_STEP}.check_the_phase`,
      documents,
    ),
    Object.freeze({
      id: "fix",
      name: "Fix the review findings",
      needs: Object.freeze(["review_the_phase"]),
      repeat: Object.freeze({
        max: FIX_LOOP_MAX_TRIES,
        allow: FIX_LOOP_ALLOWED_TRIES,
        seed: Object.freeze({
          currentCandidate: candidate(
            built,
            `${PHASE_STEP}.check_the_phase`,
            `${PHASE_STEP}.review_the_phase`,
          ),
        }),
        until:
          '$repeat.currentCandidate.decision != "repair" && $repeat.currentCandidate.reason != "repair_cycles_exhausted"',
        steps: Object.freeze([
          Object.freeze({
            id: "fix_the_review_findings",
            name: "Fix the review findings",
            uses: "harness.repair",
            inputs: stepInputs([...documents, RUN_DECISIONS]),
            outputs: stepOutput("fix_report"),
            with: Object.freeze({
              repositoryId: "$input.repositoryId",
              revision: "$repeat.currentCandidate.headSha",
              findings: "$delivery.blockingFindings",
              failedChecks: "$delivery.failedChecks",
            }),
          }),
          checked(
            "check_the_fix",
            "Check the fix",
            "fix_the_review_findings",
            repaired,
          ),
          reviewed(
            "review_the_fix",
            "Review the fix",
            "check_the_fix",
            repaired,
            `${FIX_STEP}.check_the_fix`,
            [...documents, ["dispositions", `${repaired}.outputs.fix_report`]],
          ),
        ]),
        outputs: Object.freeze({
          currentCandidate: candidate(
            repaired,
            `${FIX_STEP}.check_the_fix`,
            `${FIX_STEP}.review_the_fix`,
          ),
        }),
      }),
    }),
    reviewRuling(),
  ];
}

function unbuiltPhaseStop(): Json {
  return Object.freeze({
    id: "build_result",
    needs: Object.freeze(["phases"]),
    branch: Object.freeze({
      when: '$step.phases.outcome != "completed"',
      then: Object.freeze([
        Object.freeze({
          id: "stop_on_a_failed_phase",
          name: "Check every phase was built",
          description:
            "Stops the run before checking the change when a phase didn't finish building.",
          uses: "workflow.stop",
          with: Object.freeze({
            outcome: "needs_human",
            reason: UNBUILT_PHASE_STOP_SENTENCE,
          }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

const VERIFY_FIX_STEP = "$step.verification_fix";
const VERIFY_PROMPT =
  "Verify every check and acceptance item from the brief against the candidate and record the observed evidence next to each expected result. Bakery's own check and review results for this exact head follow; use them for the checks instead of running them. The diff from the run's base commit to the candidate follows; flag only comments and code that this diff adds, never ones already in the files at the base commit.";
const VERIFY_BUDGET = { maxTurns: 50, timeout: "60m", maxCostUsd: 6 } as const;
const REVERIFY_BUDGET = {
  maxTurns: 30,
  timeout: "20m",
  maxCostUsd: 4,
} as const;

function verifier(
  id: string,
  needs: readonly string[],
  planRef: string,
  budget: typeof VERIFY_BUDGET | typeof REVERIFY_BUDGET = VERIFY_BUDGET,
): Json {
  return writer(
    id,
    needs,
    VERIFY_PROMPT,
    [["brief", BRIEF_REF], ["plan", planRef]],
    "verification",
    budget,
    "reviewer",
    VERIFIER_CHECKOUT,
  );
}

function verificationCandidate(
  head: string,
  status: string,
  verification: string,
): Json {
  return Object.freeze({
    headSha: head,
    status,
    [VERIFICATION_SLOT]: verification,
  });
}

function verificationFix(planRef: string): Json {
  const repaired = `${VERIFY_FIX_STEP}.fix_the_verification_findings`;
  const reverified = `${VERIFY_FIX_STEP}.verify_the_fix`;
  const documents = [
    ["brief", BRIEF_REF],
    ["plan", planRef],
  ] as const;
  return Object.freeze({
    id: "verification_fix",
    name: "Fix the verification findings",
    needs: Object.freeze(["verification"]),
    repeat: Object.freeze({
      max: FIX_LOOP_ALLOWED_TRIES,
      seed: Object.freeze({
        currentCandidate: verificationCandidate(
          "$delivery.headSha",
          `${artifactOf("verification")}.facts.status`,
          artifactOf("verification"),
        ),
      }),
      until: '$repeat.currentCandidate.status != "changes"',
      steps: Object.freeze([
        Object.freeze({
          id: "fix_the_verification_findings",
          name: "Fix the verification findings",
          uses: "harness.repair",
          inputs: stepInputs([
            [
              VERIFICATION_SLOT,
              `$repeat.currentCandidate.${VERIFICATION_SLOT}`,
            ],
            ...documents,
            RUN_DECISIONS,
          ]),
          outputs: stepOutput("fix_report"),
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            revision: "$repeat.currentCandidate.headSha",
            findings: "$delivery.blockingFindings",
            failedChecks: "$delivery.failedChecks",
          }),
        }),
        checked(
          "check_the_verification_fix",
          "Check the fix",
          "fix_the_verification_findings",
          repaired,
        ),
        reviewed(
          "review_the_verification_fix",
          "Review the fix",
          "check_the_verification_fix",
          repaired,
          `${VERIFY_FIX_STEP}.check_the_verification_fix`,
          [...documents, ["dispositions", `${repaired}.outputs.fix_report`]],
          { perPhase: false },
        ),
        Object.freeze({
          ...verifier(
            "verify_the_fix",
            ["review_the_verification_fix"],
            planRef,
            REVERIFY_BUDGET,
          ),
          name: "Verify the fix",
          description:
            "Runs the plan's checks again against the fixed change and records what passed and failed.",
        }),
      ]),
      outputs: Object.freeze({
        currentCandidate: verificationCandidate(
          `${repaired}.headSha`,
          `${reverified}.outputs.verification.facts.status`,
          `${reverified}.outputs.verification`,
        ),
      }),
    }),
  });
}

function unverifiedStop(): Json {
  return Object.freeze({
    id: "verification_result",
    needs: Object.freeze(["verification_fix"]),
    branch: Object.freeze({
      when: `${VERIFY_FIX_STEP}.currentCandidate.status == "changes"`,
      then: Object.freeze([
        Object.freeze({
          id: "push_unverified_branch",
          name: "Keep the work on a branch",
          description:
            "Pushes the run's last fixed head to a branch before stopping, so a rerun can continue from it.",
          uses: "delivery.push_run_branch",
          timeout: "20m",
          with: Object.freeze({
            repositoryId: "$input.repositoryId",
            headSha: `${VERIFY_FIX_STEP}.currentCandidate.headSha`,
          }),
          effectKey: Object.freeze([
            "push_unverified",
            "$task.id",
            `${VERIFY_FIX_STEP}.currentCandidate.headSha`,
          ]),
        }),
        Object.freeze({
          id: "stop_on_failed_verification",
          needs: Object.freeze(["push_unverified_branch"]),
          name: "Check the result passed",
          timeout: "10m",
          description:
            "Stops the run before the pull request when the final check asks for changes.",
          uses: "workflow.stop",
          with: Object.freeze({
            outcome: "needs_human",
            reason: UNVERIFIED_STOP_SENTENCE,
          }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

const MERGE_STEP = "$step.merge_target";
const MERGED_HEAD = `${MERGE_STEP}.headSha`;
function failedMergeCheckStop(): Json {
  return Object.freeze({
    id: "merge_result",
    needs: Object.freeze(["check_the_merge"]),
    branch: Object.freeze({
      when: "$step.check_the_merge.allRequired != true",
      then: Object.freeze([
        Object.freeze({
          id: "stop_on_failed_merge_check",
          name: "Check the final change passed",
          description:
            "Stops the run before the pull request when the required checks fail on the final change.",
          uses: "workflow.stop",
          with: Object.freeze({
            outcome: "needs_human",
            reason: FAILED_MERGE_CHECK_STOP_SENTENCE,
          }),
        }),
      ]),
      else: Object.freeze([]),
    }),
  });
}

function tail(afterSignoff: string): Json[] {
  const planRef = `$step.${afterSignoff}.document`;
  return [
    Object.freeze({
      id: "phases",
      name: "Build each phase",
      needs: Object.freeze([afterSignoff]),
      forEach: Object.freeze({
        items: `${planRef}.facts.phases`,
        max: MAX_DOCUMENT_PHASES,
        as: "phase",
        steps: Object.freeze(buildPhase(planRef)),
      }),
    }),
    unbuiltPhaseStop(),
    verifier("verification", ["build_result"], planRef),
    verificationFix(planRef),
    unverifiedStop(),
    writer(
      "pr_description",
      ["verification_result"],
      `Write the pull request for this change. ${PULL_REQUEST_TITLE_LINE_RULE} Fill in the repository's own pull request template if it has one (look in .github and the repository's authoring guide): what the change does and why, how it was checked (from the verification), and what the reviewer should look at first. Link only to the repository named below, never to a placeholder such as OWNER/REPOSITORY. The answer in plain words comes first in the prose: when the template has a Purpose section it is Purpose's first sentence, and nothing but the template's own first line comes before the Purpose heading; without a template it is the first sentence of the description. When the brief names an issue, end Purpose (or, without a template, that opening paragraph) with a line "Closes #<number>". ${PULL_REQUEST_EVIDENCE_RULE} Keep it short.`,
      [
        ["brief", BRIEF_REF],
        ["plan", planRef],
        ["verification", `${VERIFY_FIX_STEP}.currentCandidate.verification`],
      ],
      "pr_description",
      { maxTurns: 30, timeout: "30m", maxCostUsd: 3 },
      "writer",
      CANDIDATE_CHECKOUT,
    ),
    Object.freeze({
      id: "merge_target",
      name: "Merge the target branch",
      description:
        "Merges the current target branch into the run's work. When files conflict, the work stays unmerged and the pull request names those files.",
      needs: Object.freeze(["pr_description"]),
      uses: "delivery.merge_target",
      with: Object.freeze({
        repositoryId: "$input.repositoryId",
        headSha: "$delivery.headSha",
      }),
    }),
    checked(
      "check_the_merge",
      "Check the merge",
      "merge_target",
      MERGE_STEP,
    ),
    failedMergeCheckStop(),
    Object.freeze({
      id: "push_run_branch",
      name: "Push the branch",
      description:
        "Puts the run's commits on GitHub as a branch of their own, so a pull request can be opened from it.",
      needs: Object.freeze(["merge_result"]),
      uses: "delivery.push_run_branch",
      with: Object.freeze({
        repositoryId: "$input.repositoryId",
        headSha: MERGED_HEAD,
      }),
      effectKey: Object.freeze(["push", "$task.id", MERGED_HEAD]),
    }),
    Object.freeze({
      id: "open_pull_request",
      name: "Open the pull request",
      description:
        "Opens a pull request from the pushed branch, titled and described from the task.",
      needs: Object.freeze(["push_run_branch"]),
      uses: "delivery.open_pull_request",
      with: Object.freeze({
        repositoryId: "$input.repositoryId",
        headBranch: "$step.push_run_branch.branch",
        headSha: MERGED_HEAD,
        evidence: Object.freeze([
          Object.freeze({
            artifactId:
              `${VERIFY_FIX_STEP}.currentCandidate.verification.artifactId`,
            versionId:
              `${VERIFY_FIX_STEP}.currentCandidate.verification.versionId`,
            sha256: `${VERIFY_FIX_STEP}.currentCandidate.verification.sha256`,
          }),
        ]),
        evidenceFacts: Object.freeze(["status=approve"]),
        description: Object.freeze({
          artifactId: `${artifactOf("pr_description")}.artifactId`,
          versionId: `${artifactOf("pr_description")}.versionId`,
          sha256: `${artifactOf("pr_description")}.sha256`,
        }),
      }),
      effectKey: Object.freeze(["pr", "$task.id", MERGED_HEAD]),
    }),
    Object.freeze({
      id: "done",
      needs: Object.freeze(["open_pull_request"]),
      uses: "workflow.stop",
      with: Object.freeze({ outcome: "done" }),
    }),
  ];
}

export const DELIVER_TEMPLATE_DESCRIPTIONS: Readonly<
  Record<DeliverTemplateId, string>
> = Object.freeze({
  "deliver-oneshot":
    "Plan the change as one phase, then build, check and review it, fixing review findings a limited number of times, then verify the result, fixing verification findings a limited number of times, and open a pull request.",
  "deliver-lean":
    "Research and outline the change, then build, check and review it one phase at a time, fixing review findings a limited number of times, then verify the result, fixing verification findings a limited number of times, and open a pull request.",
  "deliver-full":
    "Research, design and plan the change, then build, check and review it one phase at a time, fixing review findings a limited number of times, then verify the result, fixing verification findings a limited number of times, and open a pull request.",
  "deliver-prd":
    "Write requirements, a technical design and a plan, then build, check and review the change one phase at a time, fixing review findings a limited number of times, then verify the result, fixing verification findings a limited number of times, and open a pull request.",
});

const STEP_WORDS: Readonly<Record<string, readonly [string, string]>> = Object
  .freeze({
    questions: [
      "List the research questions",
      "Writes the questions the research must answer about the code, without suggesting a change.",
    ],
    research: [
      "Research the code",
      "Answers the research questions from the code and writes what it found, with file references.",
    ],
    design: [
      "Compare the design options",
      "Sets out the ways to make the change, recommends one, and lists the questions still open.",
    ],
    outline: [
      "Outline the change",
      "Lists the files and parts the change touches, in the order to build them.",
    ],
    outline_review: [
      "Review the outline",
      "Reads the outline against the task and lists what is missing, wrong or risky.",
    ],
    plan: [
      "Write the plan",
      "Splits the change into phases, each with the checks that prove it is done.",
    ],
    plan_review: [
      "Review the plan",
      "Reads the plan against the task and lists what is missing, wrong or risky.",
    ],
    prd: [
      "Write the requirements",
      "Writes the problem, how success is measured, what the change must do and what is out of scope.",
    ],
    tdd: [
      "Write the technical design",
      "Writes how the change will be built, from the approved requirements.",
    ],
    pr_description: [
      "Write the pull request description",
      "Describes the change for the person who reviews the pull request: what it does, why, and how it was checked.",
    ],
    verification: [
      "Verify the build",
      "Runs the checks the plan promises against the built change and records what passed and failed.",
    ],
  });

const VARIANT_WORDS: Readonly<
  Record<string, Readonly<Record<string, readonly [string, string]>>>
> = Object.freeze({
  "deliver-prd": {
    research: [
      "Research the code",
      "Reads the code the requirements will touch and writes what it found, with file references.",
    ],
  },
  "deliver-oneshot": {
    plan: [
      "Write the plan",
      "Turns the task's acceptance criteria into a plan with one phase.",
    ],
  },
});

const SIGNOFF_SUBJECT: Readonly<Record<string, string>> = Object.freeze({
  plan_signoff: "the plan",
  outline_signoff: "the outline",
  design_signoff: "the design",
  prd_signoff: "the requirements",
  tdd_signoff: "the technical design",
});

function present(
  template: DeliverTemplateId,
  steps: readonly Json[],
  signoff?: string,
): Json[] {
  return steps.map((step) => {
    const id = step.id as string;
    if (step.uses === "agent.freeform") {
      const words = VARIANT_WORDS[template]?.[id] ?? STEP_WORDS[id];
      return words === undefined
        ? step
        : Object.freeze({ ...step, name: words[0], description: words[1] });
    }
    if (step.branch !== undefined) {
      const branch = step.branch as Json;
      const subject = SIGNOFF_SUBJECT[id];
      return Object.freeze({
        ...step,
        branch: Object.freeze({
          ...branch,
          then: Object.freeze(
            present(template, branch.then as Json[], subject),
          ),
        }),
      });
    }
    if (step.uses === "human.approval" && signoff !== undefined) {
      return Object.freeze({
        ...step,
        name: `Approve ${signoff}`,
        description:
          `Waits for a person to approve ${signoff} on the task page. Skipped if the run was started without waiting for approval.`,
      });
    }
    return step;
  });
}

export function deliverTemplateDefinition(
  id: DeliverTemplateId,
): WorkflowPresetDocument {
  const { steps } = prefix(id);
  const last = steps[steps.length - 1].id as string;
  return Object.freeze({
    apiVersion: "bakery.dev/v1" as const,
    kind: "workflow" as const,
    name: id,
    description: DELIVER_TEMPLATE_DESCRIPTIONS[id],
    limits: Object.freeze({ wallClock: "7d" }),
    inputs: Object.freeze({
      repositoryId: Object.freeze({ type: "uuid", required: true }),
      brief: Object.freeze({ type: "TaskBrief", required: true }),
      gates: Object.freeze({
        type: "string",
        enum: Object.freeze(["plan", "none"]),
        required: true,
      }),
    }),
    steps: Object.freeze([
      Object.freeze({
        id: "brief",
        uses: "task.brief",
        with: Object.freeze({
          brief: "$input.brief",
          repositoryId: "$input.repositoryId",
        }),
      }),
      ...present(id, steps),
      ...present(id, tail(last)),
    ]),
  }) as unknown as WorkflowPresetDocument;
}

export const DELIVER_PLAN_STEP_KEYS: readonly string[] = Object.freeze([
  ...new Set(DELIVER_TEMPLATE_IDS.map((id) => prefix(id).plan)),
]);
