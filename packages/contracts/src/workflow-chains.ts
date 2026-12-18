import { z } from "zod";

export const WORKFLOW_START_ACTION = "workflow.start";
export const HUMAN_ASK_ACTION = "human.ask";

export const WORKFLOW_START_DEPTH_LIMIT = 5;

export const HUMAN_ASK_DEFAULT_TIMEOUT_HOURS = 72;
export const HUMAN_ASK_MAX_TIMEOUT_HOURS = 168;

const ANSWER_ID = /^[a-z][a-z0-9_]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const HumanAskAnswerSchema = z.object({
  id: z.string().regex(ANSWER_ID).describe(
    "Stable answer key a later step branches on, such as yes or make_video: a lower-case letter, then up to 39 lower-case letters, digits or underscores.",
  ),
  label: z.string().trim().min(1).max(100).describe(
    "Words the person sees on the answer button in the Inbox, 1 to 100 characters.",
  ),
}).strict().describe(
  "One answer an Ask a person step offers; each answer is its own path in the workflow.",
);
export type HumanAskAnswer = z.output<typeof HumanAskAnswerSchema>;

export const HumanAskAnswersSchema = z.array(HumanAskAnswerSchema).min(2).max(
  8,
).superRefine((answers, context) => {
  const seen = new Set<string>();
  for (const [index, answer] of answers.entries()) {
    if (seen.has(answer.id)) {
      context.addIssue({
        code: "custom",
        path: [index, "id"],
        message: `Two answers share the key ${answer.id}.`,
      });
    }
    seen.add(answer.id);
  }
}).describe(
  "The two to eight answers the person chooses from, in the order they are shown, each with its own key.",
);

export const HumanAskStepInputSchema = z.object({
  prompt: z.string().trim().min(1).max(2000).describe(
    "The question, shown in the Inbox as written, 1 to 2000 characters.",
  ),
  to: z.string().trim().min(1).max(200).describe(
    "Who is asked: one member's principal id, or @ and a role or group handle such as @finance. Every active member it names gets the question in their Inbox and the first answer counts.",
  ),
  answers: HumanAskAnswersSchema,
  defaultAnswer: z.string().regex(ANSWER_ID).describe(
    "Key of the answer the step takes when nobody answers before the timeout; it must be one of the answers.",
  ),
  timeoutHours: z.number().int().min(1).max(HUMAN_ASK_MAX_TIMEOUT_HOURS)
    .optional().describe(
      `Hours to wait for an answer before the default is taken, 1 to ${HUMAN_ASK_MAX_TIMEOUT_HOURS}; ${HUMAN_ASK_DEFAULT_TIMEOUT_HOURS} when left out.`,
    ),
}).strict().superRefine((input, context) => {
  if (!input.answers.some((answer) => answer.id === input.defaultAnswer)) {
    context.addIssue({
      code: "custom",
      path: ["defaultAnswer"],
      message:
        `The default answer ${input.defaultAnswer} is not one of the answers.`,
    });
  }
}).describe(
  "Input of a human.ask step after its values are resolved: the question, who is asked, the answers that each become a path, and the answer taken on timeout.",
);
export type HumanAskStepInput = z.output<typeof HumanAskStepInputSchema>;

const JsonRecordSchema = z.record(
  z.string().min(1).max(64).describe(
    "Name of an input the started workflow declares.",
  ),
  z.unknown().describe("Typed value passed to that input."),
).describe("Inputs passed to the started workflow, by declared input name.");

export const WorkflowStartStepInputSchema = z.object({
  workflow: z.string().regex(UUID).describe(
    "The workflow to start, by its id. Its version in use when the step runs is the one started.",
  ),
  with: JsonRecordSchema.optional(),
  wait: z.boolean().optional().describe(
    "True waits for the started run to end and hands its outputs on; false, the default, carries on once it has started.",
  ),
}).strict().describe(
  "Input of a workflow.start step after its values are resolved: which workflow to start, its inputs, and whether to wait for it.",
);
export type WorkflowStartStepInput = z.output<
  typeof WorkflowStartStepInputSchema
>;

export function humanAskTimeoutMs(input: HumanAskStepInput): number {
  return (input.timeoutHours ?? HUMAN_ASK_DEFAULT_TIMEOUT_HOURS) * 3_600_000;
}

type AuthoredStep = Readonly<{
  uses: string;
  path: readonly (string | number)[];
  with: unknown;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function authoredStepsUsing(
  definition: unknown,
  action: string,
): AuthoredStep[] {
  const found: AuthoredStep[] = [];
  const visit = (
    value: unknown,
    path: readonly (string | number)[],
    depth: number,
  ): void => {
    if (depth > 64) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...path, index], depth + 1));
      return;
    }
    if (!isRecord(value)) return;
    if (value["uses"] === action) {
      found.push({ uses: action, path, with: value["with"] });
    }
    for (const [key, entry] of Object.entries(value)) {
      visit(entry, [...path, key], depth + 1);
    }
  };
  visit(definition, [], 0);
  return found;
}

export function startedWorkflowIds(definition: unknown): string[] {
  const ids = new Set<string>();
  for (const step of authoredStepsUsing(definition, WORKFLOW_START_ACTION)) {
    const target = isRecord(step.with) ? step.with["workflow"] : undefined;
    if (typeof target === "string" && UUID.test(target)) {
      ids.add(target.toLowerCase());
    }
  }
  return [...ids];
}

export function findStartLoop(
  starts: ReadonlyMap<string, readonly string[]>,
  from: string,
): string[] | null {
  const visiting: string[] = [];
  const done = new Set<string>();
  const walk = (workflow: string): string[] | null => {
    if (workflow === from && visiting.length > 0) return [...visiting, from];
    if (done.has(workflow) || visiting.includes(workflow)) return null;
    visiting.push(workflow);
    for (const next of starts.get(workflow) ?? []) {
      const loop = walk(next);
      if (loop !== null) return loop;
    }
    visiting.pop();
    done.add(workflow);
    return null;
  };
  return walk(from);
}

export function startLoopSentence(names: readonly string[]): string {
  const hops = names.slice(1).map((name, index) =>
    `${names[index]} starts ${name}`
  );
  return `This workflow would start itself: ${
    hops.join(", then ")
  }. Remove one of these Start a workflow steps.`;
}

export type WorkflowChainIssue = Readonly<{
  path: readonly (string | number)[];
  code: string;
  message: string;
}>;

export function humanAskIssues(definition: unknown): WorkflowChainIssue[] {
  const issues: WorkflowChainIssue[] = [];
  for (const step of authoredStepsUsing(definition, HUMAN_ASK_ACTION)) {
    if (!isRecord(step.with)) continue;
    if (JSON.stringify(step.with).includes('"$')) continue;
    const parsed = HumanAskStepInputSchema.safeParse(step.with);
    if (parsed.success) continue;
    const first = parsed.error.issues[0]!;
    issues.push({
      path: [
        ...step.path,
        "with",
        ...first.path.map((part) =>
          typeof part === "number" ? part : String(part)
        ),
      ],
      code: "human_ask_input_invalid",
      message: first.message,
    });
  }
  return issues;
}
