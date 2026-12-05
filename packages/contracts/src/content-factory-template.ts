import { FREEFORM_READ_ONLY_TOOLS } from "./freeform-tools.ts";
import type { WorkflowPresetDocument } from "./workflow-presets.ts";

type Json = Readonly<Record<string, unknown>>;

const BRIEF_REF = "$step.brief.artifact.versionId";
const DRAFT_BUDGET = { maxTurns: 40, timeout: "30m", maxCostUsd: 3 } as const;
const REVIEW_BUDGET = { maxTurns: 30, timeout: "20m", maxCostUsd: 2 } as const;

type StepWords = Readonly<{ name: string; description: string }>;

export const CONTENT_FACTORY_STEP_WORDS = Object.freeze(
  {
    draft: {
      name: "Write the draft",
      description: "An agent writes the piece from the brief.",
    },
    review: {
      name: "Review the draft",
      description: "A second agent reads the draft and asks for changes.",
    },
    revise: {
      name: "Revise the draft",
      description:
        "The writing agent rewrites the draft using the review's findings.",
    },
    approve: {
      name: "Approve the draft",
      description: "The run waits until someone approves the draft.",
    },
    publish: {
      name: "Publish a document",
      description: "Saves the approved draft as a document.",
    },
  } satisfies Record<string, StepWords>,
);

const WORDS = CONTENT_FACTORY_STEP_WORDS;

function agentStep(
  id: string,
  words: StepWords,
  needs: readonly string[],
  prompt: string,
  from: readonly (readonly [name: string, ref: string])[],
  budget: { maxTurns: number; timeout: string; maxCostUsd: number },
  role: "writer" | "reviewer",
): Json {
  return Object.freeze({
    id,
    ...words,
    needs: Object.freeze([...needs]),
    uses: "agent.freeform",
    role,
    inputs: Object.freeze(
      from.map(([name, ref]) => Object.freeze({ name, from: ref })),
    ),
    outputs: Object.freeze([Object.freeze({ name: id, kind: id })]),
    with: Object.freeze({
      prompt,
      ...budget,
      allowedTools: FREEFORM_READ_ONLY_TOOLS,
    }),
  });
}

export const CONTENT_FACTORY_DEFINITION: WorkflowPresetDocument = Object
  .freeze({
    apiVersion: "bakery.dev/v1" as const,
    kind: "workflow" as const,
    name: "content-factory",
    description:
      "Turn a written brief into a reviewed, approved document without touching a repository.",
    inputs: Object.freeze({
      brief: Object.freeze({ type: "TaskBrief", required: true }),
    }),
    steps: Object.freeze([
      Object.freeze({
        id: "brief",
        uses: "task.brief",
        with: Object.freeze({ brief: "$input.brief" }),
      }),
      agentStep(
        "draft",
        WORDS.draft,
        ["brief"],
        "Write the document the brief asks for. Follow its audience, length and tone.",
        [["brief", BRIEF_REF]],
        DRAFT_BUDGET,
        "writer",
      ),
      agentStep(
        "review",
        WORDS.review,
        ["draft"],
        "Review the draft against the brief. List every blocking finding with the passage it concerns.",
        [["brief", BRIEF_REF], ["draft", "$step.draft.outputs.draft"]],
        REVIEW_BUDGET,
        "reviewer",
      ),
      agentStep(
        "revise",
        WORDS.revise,
        ["review"],
        "Rewrite the draft so it resolves every finding in the review. Keep what the review did not question, and follow the brief's audience, length and tone.",
        [
          ["brief", BRIEF_REF],
          ["draft", "$step.draft.outputs.draft"],
          ["review", "$step.review.outputs.review"],
        ],
        DRAFT_BUDGET,
        "writer",
      ),
      Object.freeze({
        id: "approve",
        ...WORDS.approve,
        needs: Object.freeze(["revise"]),
        uses: "human.approval",
        with: Object.freeze({
          prompt: "Approve the reviewed draft.",
        }),
      }),
      Object.freeze({
        id: "publish",
        ...WORDS.publish,
        needs: Object.freeze(["approve"]),
        uses: "artifact.publish",
        with: Object.freeze({ artifact: "$step.revise.outputs.revise" }),
      }),
    ]),
  });
