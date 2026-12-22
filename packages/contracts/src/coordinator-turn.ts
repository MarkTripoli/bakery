import { z } from "zod";

/** Largest agent reply body, bytes. */
export const MAX_REPLY_BYTES = 32 * 1024;

export const CoordinatorReplyEffectSchema = z.object({
  type: z.literal("reply").describe(
    "Discriminator selecting the reply effect.",
  ),
  body: z.string().min(1).max(MAX_REPLY_BYTES).describe(
    "Agent reply text Bakery appends to the transcript as an agent_output message.",
  ),
}).strict().describe(
  "Effect asking Bakery to append one agent reply message to the conversation.",
);

export const CoordinatorQuestionEffectSchema = z.object({
  type: z.literal("question").describe(
    "Discriminator selecting the question effect.",
  ),
  prompt: z.string().min(1).max(4000).describe(
    "Question text the agent wants a participant to answer.",
  ),
  options: z.array(
    z.object({
      id: z.string().min(1).max(100).describe("Stable option identifier."),
      label: z.string().min(1).max(300).describe(
        "Human-readable option label.",
      ),
    }).strict().describe("One selectable answer option."),
  ).max(20).describe("Closed set of allowed answers.").optional().describe(
    "Optional closed set of allowed answers.",
  ),
  allowFreeText: z.boolean().describe("Free-text answer flag.").optional()
    .describe(
      "Whether a free-text answer is accepted besides the options; defaults to true only when no options are listed.",
    ),
  audience: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("task_participants").describe(
        "Discriminator selecting every participant of the conversation.",
      ),
    }).strict().describe("Audience of all conversation participants."),
    z.object({
      type: z.literal("principals").describe(
        "Discriminator selecting an explicit principal list.",
      ),
      principalIds: z.array(z.string().uuid().describe("Principal id."))
        .min(1).max(50).describe(
          "Principals allowed to read and answer or decide; everyone else gets not found.",
        ),
    }).strict().describe(
      "Audience restricted to explicit principals, who alone can read and answer or decide it.",
    ),
  ]).describe("Audience selector.").optional().describe(
    "Actor scope allowed to read and answer; defaults to task participants.",
  ),
  expiresInSeconds: z.number().int().min(60).max(30 * 24 * 60 * 60)
    .describe("Question lifetime in seconds.").optional()
    .describe(
      "Seconds until the question expires; defaults to seven days.",
    ),
}).strict().describe(
  "Effect asking Bakery to open a durable question bound to the asking turn.",
);

export const CoordinatorPlanRevisionEffectSchema = z.object({
  type: z.literal("planRevision").describe(
    "Discriminator selecting the plan revision effect.",
  ),
  title: z.string().min(1).max(300).describe("Proposed plan title."),
  steps: z.array(
    z.object({
      id: z.string().min(1).max(100).describe("Stable step identifier."),
      title: z.string().min(1).max(300).describe("Short step title."),
      detail: z.string().max(4000).describe("Step detail text."),
    }).strict().describe("One proposed plan step."),
  ).min(1).max(100).describe("Ordered proposed plan steps."),
}).strict().describe(
  "Effect proposing a plan revision; Bakery stores it as the task's next plan revision and requests approval when the stage policy needs a human.",
);

export const CoordinatorDefinitionProposalEffectSchema = z.object({
  type: z.literal("definitionProposal").describe(
    "Discriminator selecting the definition proposal effect.",
  ),
  workflowId: z.uuid().describe(
    "Unlisted definition this conversation's coordinator proposed earlier and a person accepted; the proposal replaces its draft. Omit to propose a new unlisted definition.",
  ).optional().describe(
    "Target unlisted definition; omitted when proposing a new one.",
  ),
  name: z.string().min(1).max(200).describe(
    "Plain-language name a person sees for the proposed workflow; becomes the unlisted definition's name when a new one is accepted.",
  ),
  definition: z.record(
    z.string().describe("Workflow definition root key."),
    z.unknown().describe("Workflow definition root value."),
  ).describe(
    "Complete workflow definition document the draft should hold after acceptance. Bakery stores it as a waiting proposal; nothing is written to any draft until a person accepts it through the editor's own draft operations, and publish validates it like any draft.",
  ),
}).strict().describe(
  "Effect proposing an unlisted workflow definition draft; a person accepts or rejects it, an agent never can.",
);

export const CoordinatorNoopEffectSchema = z.object({
  type: z.literal("noop").describe("Discriminator selecting the noop effect."),
}).strict().describe("Effect asking Bakery to change nothing.");

export const CoordinatorEffectSchema = z.discriminatedUnion("type", [
  CoordinatorReplyEffectSchema,
  CoordinatorQuestionEffectSchema,
  CoordinatorPlanRevisionEffectSchema,
  CoordinatorDefinitionProposalEffectSchema,
  CoordinatorNoopEffectSchema,
]).describe("One typed effect a coordinator turn asks Bakery to apply.");
export type CoordinatorEffect = z.infer<typeof CoordinatorEffectSchema>;

/** Worker action name registered for coordinator turns; never a workflow step. */
export const COORDINATOR_TURN_ACTION = "coordinator.turn";

/** Canonical job input transport bound (`executionJobInputFitsTransport`). */
export const COORDINATOR_INPUT_MAX_BYTES = 100_000;
/** `buildCoordinatorTurnJobInput` trims the transcript to this many bytes. */
export const COORDINATOR_INPUT_TARGET_BYTES = 90_000;
export const COORDINATOR_SIDE_TASK_TARGET_BYTES = 40_000;
export const COORDINATOR_WORKFLOW_DRAFTS_MAX = 20;
export const COORDINATOR_DRAFT_DEFINITIONS_MAX_BYTES = 24_000;
/**
 * Worker terminal result payload cap is `WORKER_RESULT_MAX_BYTES` = 32_000
 * (apps/worker/src/types.ts:19, enforced at supervisor-execution.ts:1111).
 * The output bound is min(65536, 32000 - 4096), leaving envelope headroom.
 */
export const COORDINATOR_OUTPUT_MAX_BYTES = Math.min(65_536, 32_000 - 4_096);

const encoder = new TextEncoder();
function byteLength(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

/** Canonical (sorted keys, undefined dropped) JSON, as admission measures it. */
function canonicalJson(value: unknown): string {
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(normalize);
    if (entry !== null && typeof entry === "object") {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(entry).sort()) {
        const child = (entry as Record<string, unknown>)[key];
        if (child !== undefined) sorted[key] = normalize(child);
      }
      return sorted;
    }
    return entry;
  };
  return JSON.stringify(normalize(value));
}

/** Question effect the agent may emit: audience is always every participant. */
export const CoordinatorAgentQuestionEffectSchema =
  CoordinatorQuestionEffectSchema.extend({
    audience: z.object({
      type: z.literal("task_participants").describe(
        "Discriminator selecting every participant of the conversation.",
      ),
    }).strict().describe("Audience of all conversation participants.")
      .optional().describe(
        "Actor scope allowed to answer; the agent can only address all task participants.",
      ),
  }).strict().describe(
    "Question effect emitted by the agent; restricted audiences are not allowed because the agent holds no user identities.",
  );

export const CoordinatorAgentEffectSchema = z.discriminatedUnion("type", [
  CoordinatorReplyEffectSchema,
  CoordinatorAgentQuestionEffectSchema,
  CoordinatorPlanRevisionEffectSchema,
  CoordinatorDefinitionProposalEffectSchema,
  CoordinatorNoopEffectSchema,
]).describe(
  "One typed effect the live coordinator agent may ask Bakery to apply.",
);

/** What the model emits; basis of the `--json-schema` argument. */
export const CoordinatorModelOutputSchema = z.object({
  effects: z.array(CoordinatorAgentEffectSchema).max(20).describe(
    "Ordered effects Bakery applies for this turn; at most twenty.",
  ),
}).strict().describe(
  "Structured coordinator turn answer emitted by the model.",
);

export const COORDINATOR_REASONING_MAX_CHARS = 8_000;

export const CoordinatorReasoningSchema = z.object({
  text: z.string().min(1).max(COORDINATOR_REASONING_MAX_CHARS).describe(
    "The model's reasoning for this turn as the harness streamed it, trimmed to the most recent characters that fit.",
  ),
  durationMs: z.number().int().min(0).max(24 * 60 * 60 * 1000).describe(
    "Milliseconds the model spent reasoning before it answered.",
  ),
}).strict().describe(
  "Reasoning the agent showed while it worked on one turn; Bakery stores it on the turn's first reply so people can see how the agent got there.",
);
export type CoordinatorReasoning = z.infer<typeof CoordinatorReasoningSchema>;

export const COORDINATOR_WORK_TOOLS_MAX = 100;
export const COORDINATOR_WORK_FILES_MAX = 200;
export const COORDINATOR_WORK_PATH_MAX_CHARS = 1_000;

export const CoordinatorTurnWorkSchema = z.object({
  toolsUsed: z.array(
    z.string().min(1).max(200).describe(
      "Name of one tool the agent called during the turn.",
    ),
  ).max(COORDINATOR_WORK_TOOLS_MAX).describe(
    "Distinct tools the agent called during the turn, in first-use order.",
  ),
  filesChanged: z.array(
    z.string().min(1).max(COORDINATOR_WORK_PATH_MAX_CHARS).describe(
      "Repository-relative path of one file the turn changed.",
    ),
  ).max(COORDINATOR_WORK_FILES_MAX).describe(
    "Distinct files the turn changed, in first-change order.",
  ),
}).strict().describe(
  "What the agent did while answering one turn: the tools it called and the files it changed.",
);
export type CoordinatorTurnWork = z.infer<typeof CoordinatorTurnWorkSchema>;

export const CoordinatorTurnJobOutputSchema = z.object({
  effects: z.array(CoordinatorAgentEffectSchema).max(20).describe(
    "Ordered effects Bakery applies for this turn; at most twenty.",
  ),
  reasoning: CoordinatorReasoningSchema.optional().describe(
    "Reasoning the model streamed for this turn; omitted when the harness streamed none.",
  ),
  work: CoordinatorTurnWorkSchema.optional().describe(
    "Tools called and files changed during the turn; omitted when the harness does not report them.",
  ),
  model: z.string().min(1).max(200).describe(
    "Model identifier that produced the answer.",
  ),
  claudeCodeVersion: z.string().min(1).max(100).describe(
    "Claude Code harness version that ran the turn.",
  ),
  sessionId: z.string().min(1).max(200).describe("Harness session id.")
    .optional()
    .describe(
      "Harness session id of the turn, when the harness exposes one.",
    ),
}).strict().superRefine((value, ctx) => {
  if (byteLength(value) > COORDINATOR_OUTPUT_MAX_BYTES) {
    ctx.addIssue({
      code: "custom",
      message:
        `Serialized coordinator output exceeds ${COORDINATOR_OUTPUT_MAX_BYTES} bytes.`,
    });
  }
}).describe(
  "Result of one coordinator turn: effects plus harness provenance, capped in total serialized size.",
);
export type CoordinatorTurnJobOutput = z.infer<
  typeof CoordinatorTurnJobOutputSchema
>;

/** JSON Schema handed to the harness so it emits only valid effects. */
export function coordinatorOutputJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(CoordinatorModelOutputSchema, {
    target: "draft-7",
  }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

const decimal = z.string().max(20).regex(/^(0|[1-9][0-9]*)$/).describe(
  "Lossless nonnegative decimal sequence number.",
);
const optionalId = z.uuid().describe("Exact resource identity.");
const nullValue = z.null().describe("Explicit absent value.");
function orNull<T extends z.ZodType>(schema: T, description: string) {
  return z.union([schema, nullValue]).describe(description);
}
const recordKey = z.string().describe("Field name.");

export const CoordinatorTurnMessageSchema = z.object({
  sequence: decimal.describe("Message sequence number as a decimal string."),
  role: z.enum(["participant", "agent"]).describe(
    "Author role; never a principal id.",
  ),
  messageType: z.string().min(1).max(100).describe("Stored message type."),
  intent: z.string().max(100).describe("Stored message intent."),
  body: z.string().max(100_000).describe("Message body text."),
}).strict().describe("One transcript message shown to the coordinator agent.");

export const CoordinatorWorkflowDraftSchema = z.object({
  workflowId: z.uuid().describe(
    "Workflow this conversation's coordinator proposed and a person accepted; a definition proposal naming it changes it.",
  ),
  name: z.string().min(1).max(200).describe("Workflow name a person sees."),
  draftVersion: orNull(
    z.number().int().positive().describe("Draft version number."),
    "Draft version the turn opened; null when the workflow has only a published version.",
  ),
  definition: orNull(
    z.record(recordKey, z.unknown().describe("Definition field value."))
      .describe("Workflow definition document."),
    "Workflow definition as the turn opened it; null when it is not shown to this turn.",
  ),
}).strict().describe(
  "One workflow this conversation may refine, as it stood when the turn started.",
);
export type CoordinatorWorkflowDraft = z.infer<
  typeof CoordinatorWorkflowDraftSchema
>;

export const COORDINATOR_TASK_BRIEF_MAX_CHARS = 8_000;
export const COORDINATOR_TASK_PLAN_MAX_CHARS = 10_000;
export const COORDINATOR_TASK_APPROVAL_NOTE_MAX_CHARS = 2_000;
export const COORDINATOR_TASK_STEPS_MAX = 40;
export const COORDINATOR_TASK_REASON_MAX_CHARS = 400;
export const COORDINATOR_TASK_QUESTIONS_MAX = 20;
export const COORDINATOR_TASK_QUESTION_MAX_CHARS = 1_000;

export const CoordinatorTaskStateSchema = z.object({
  title: z.string().max(500).describe("Task title a person sees."),
  status: z.string().max(40).describe("Task status, such as active or failed."),
  brief: z.string().max(COORDINATOR_TASK_BRIEF_MAX_CHARS).describe(
    "Task brief (its description), cut at the limit.",
  ),
  briefTruncated: z.boolean().describe(
    "True when the brief was longer than the limit and was cut.",
  ),
  approvedPlan: orNull(
    z.object({
      source: z.enum(["run_approval", "run_published", "task_revision"])
        .describe(
          "Where the plan came from: a run plan a person approved, a run plan still waiting, or the task's plan revision.",
        ),
      approved: z.boolean().describe("True when a person approved this plan."),
      text: z.string().max(COORDINATOR_TASK_PLAN_MAX_CHARS).describe(
        "Plan text, cut at the limit.",
      ),
      truncated: z.boolean().describe("True when the plan text was cut."),
      approval: orNull(
        z.object({
          decidedAt: orNull(
            z.string().max(40).describe(
              "When the person approved the plan, as an ISO 8601 time.",
            ),
            "When the person approved the plan, or null when not recorded.",
          ),
          note: orNull(
            z.string().max(COORDINATOR_TASK_APPROVAL_NOTE_MAX_CHARS).describe(
              "Conditions or comments the person gave with the approval, cut at the limit.",
            ),
            "Conditions or comments given with the approval, or null when none.",
          ),
        }).strict().describe("The person's approval of this plan."),
        "The person's approval of this plan, or null when it is not approved.",
      ).optional().describe(
        "The person's approval of this plan; null when not approved, absent from older turns.",
      ),
    }).strict().describe("Latest plan of the task."),
    "Latest plan of the task, or null when it has none.",
  ),
  latestRun: orNull(
    z.object({
      id: z.uuid().describe("Run identifier."),
      workflowName: orNull(
        z.string().max(200).describe("Workflow name."),
        "Workflow the run ran, or null when unknown.",
      ),
      status: z.string().max(40).describe("Run status."),
      outcome: orNull(
        z.string().max(80).describe("Run outcome."),
        "Run outcome, or null while it has none.",
      ),
      outcomeReason: orNull(
        z.string().max(COORDINATOR_TASK_REASON_MAX_CHARS).describe(
          "Why the run ended this way.",
        ),
        "Why the run ended this way, or null.",
      ),
      steps: z.array(
        z.object({
          stepKey: z.string().max(200).describe("Step key in the workflow."),
          status: z.string().max(40).describe("Step status."),
          failureReason: orNull(
            z.string().max(COORDINATOR_TASK_REASON_MAX_CHARS).describe(
              "Why the step failed.",
            ),
            "Why the step failed, or null when it did not.",
          ),
        }).strict().describe("Latest attempt of one run step."),
      ).max(COORDINATOR_TASK_STEPS_MAX).describe(
        "Latest attempt of each step, in workflow order.",
      ),
      stepsOmitted: z.number().int().min(0).describe(
        "Steps left out because of the limit.",
      ),
    }).strict().describe("The task's newest run."),
    "The task's newest run, or null when it never ran.",
  ),
  openQuestions: z.array(
    z.object({
      kind: z.string().max(40).describe("Question or approval."),
      prompt: z.string().max(COORDINATOR_TASK_QUESTION_MAX_CHARS).describe(
        "What the question asks, cut at the limit.",
      ),
    }).strict().describe("One open question or approval on the task."),
  ).max(COORDINATOR_TASK_QUESTIONS_MAX).describe(
    "Questions and approvals on the task still awaiting an answer, oldest first.",
  ),
}).strict().describe(
  "The task's real state as the turn started: brief, latest plan, newest run with its steps, and open questions.",
);
export type CoordinatorTaskState = z.infer<typeof CoordinatorTaskStateSchema>;

export const CoordinatorTurnJobInputSchema = z.object({
  turnId: z.uuid().describe("Conversation turn this job answers."),
  conversationId: z.uuid().describe("Conversation the turn belongs to."),
  contextThroughSequence: decimal.describe(
    "Highest message sequence the agent may see.",
  ),
  messages: z.array(CoordinatorTurnMessageSchema).max(1000).describe(
    "Transcript messages, ascending by sequence, possibly trimmed at the front.",
  ),
  truncatedBeforeSequence: orNull(
    decimal,
    "When older messages were dropped, the lowest kept sequence; otherwise null.",
  ),
  scope: z.object({
    applicationId: orNull(optionalId, "Application scope, if any."),
    repositoryId: orNull(optionalId, "Repository scope, if any."),
    taskId: orNull(optionalId, "Task the plan attaches to, if any."),
  }).strict().describe("Conversation scope."),
  openQuestions: z.array(
    z.record(recordKey, z.unknown().describe("Question field value.")).describe(
      "One open question as stored.",
    ),
  ).max(50).describe("Questions still awaiting an answer."),
  currentPlanRevision: orNull(
    z.record(
      recordKey,
      z.unknown().describe("Plan context field value."),
    ).describe("Current plan revision context as stored."),
    "Current plan revision context, or null.",
  ),
  workflowDrafts: z.array(CoordinatorWorkflowDraftSchema).max(
    COORDINATOR_WORKFLOW_DRAFTS_MAX,
  ).describe("Workflows this conversation may refine, newest first.")
    .optional()
    .describe(
      "Workflows this conversation may refine; omitted when it has none.",
    ),
  taskState: CoordinatorTaskStateSchema.optional().describe(
    "The task's real state; omitted when the conversation has no task.",
  ),
  model: z.string().min(1).max(200).describe(
    "Model name the turn runs on, chosen in the task's chat.",
  ).optional().describe(
    "Model the worker runs the turn on instead of the agent's own model; omitted when the task has no chat model and the agent's model applies.",
  ),
  sideChat: z.object({
    taskMessages: z.array(CoordinatorTurnMessageSchema).max(1000).describe(
      "The task's own conversation, ascending by sequence, possibly trimmed at the front; read-only context for the question in `messages`.",
    ),
  }).strict().describe(
    "Present when the turn answers one person's private side question about a task: the agent replies to that person only and never acts on the task.",
  ).optional().describe(
    "Side-chat marker and the task conversation the question is about; omitted for a task's own conversation.",
  ),
  limits: z.object({
    maxEffects: z.number().int().describe("Most effects the answer may hold."),
    maxReplyBytes: z.number().int().describe("Largest reply body in bytes."),
    maxOutputBytes: z.number().int().describe(
      "Largest serialized answer in bytes.",
    ),
  }).strict().describe("Output limits the agent must respect."),
}).strict().superRefine((value, ctx) => {
  if (
    encoder.encode(canonicalJson(value)).length > COORDINATOR_INPUT_MAX_BYTES
  ) {
    ctx.addIssue({
      code: "custom",
      message:
        `Canonical coordinator job input exceeds ${COORDINATOR_INPUT_MAX_BYTES} bytes.`,
    });
  }
}).describe(
  "Input of one coordinator turn job; canonical size fits the job transport.",
);
export type CoordinatorTurnJobInput = z.infer<
  typeof CoordinatorTurnJobInputSchema
>;

/** Provider-neutral turn snapshot the builder consumes (subset of the executor input). */
export type CoordinatorTurnSource = Readonly<{
  turnId: string;
  conversationId: string;
  contextThroughSequence: string;
  messages: ReadonlyArray<
    Readonly<{
      sequence: string;
      authorId: string | null;
      messageType: string;
      intent: string;
      body: string;
    }>
  >;
  scope: Readonly<{
    applicationId: string | null;
    repositoryId: string | null;
    taskId: string | null;
  }>;
  openQuestions: readonly unknown[];
  currentPlanRevision: unknown | null;
  workflowDrafts?: readonly CoordinatorWorkflowDraft[];
  taskState?: CoordinatorTaskState | null;
  model?: string | null;
  sideChat?: Readonly<{
    taskMessages: CoordinatorTurnSource["messages"];
  }>;
}>;

/** Build the job input, dropping oldest messages until it fits 90000 bytes. */
export function buildCoordinatorTurnJobInput(
  source: CoordinatorTurnSource,
): CoordinatorTurnJobInput {
  const all = source.messages.map((message) => ({
    sequence: message.sequence,
    role: message.authorId === null ? "agent" as const : "participant" as const,
    messageType: message.messageType,
    intent: message.intent,
    body: message.body,
  }));
  const taskMessages = (source.sideChat?.taskMessages ?? []).map((message) => ({
    sequence: message.sequence,
    role: message.authorId === null ? "agent" as const : "participant" as const,
    messageType: message.messageType,
    intent: message.intent,
    body: message.body,
  }));
  let keptTaskMessages = taskMessages;
  while (
    keptTaskMessages.length > 0 &&
    encoder.encode(canonicalJson(keptTaskMessages)).length >
      COORDINATOR_SIDE_TASK_TARGET_BYTES
  ) keptTaskMessages = keptTaskMessages.slice(1);
  const make = (drop: number): CoordinatorTurnJobInput => {
    const messages = all.slice(drop);
    return {
      turnId: source.turnId,
      conversationId: source.conversationId,
      contextThroughSequence: source.contextThroughSequence,
      messages,
      truncatedBeforeSequence: drop > 0 && messages.length > 0
        ? messages[0].sequence
        : drop > 0
        ? source.contextThroughSequence
        : null,
      scope: { ...source.scope },
      openQuestions: source.openQuestions as CoordinatorTurnJobInput[
        "openQuestions"
      ],
      currentPlanRevision: source
        .currentPlanRevision as CoordinatorTurnJobInput[
          "currentPlanRevision"
        ],
      ...(source.workflowDrafts?.length
        ? {
          workflowDrafts: source.workflowDrafts.slice(
            0,
            COORDINATOR_WORKFLOW_DRAFTS_MAX,
          ),
        }
        : {}),
      ...(source.taskState ? { taskState: source.taskState } : {}),
      ...(source.model ? { model: source.model } : {}),
      ...(source.sideChat
        ? { sideChat: { taskMessages: keptTaskMessages } }
        : {}),
      limits: {
        maxEffects: 20,
        maxReplyBytes: MAX_REPLY_BYTES,
        maxOutputBytes: COORDINATOR_OUTPUT_MAX_BYTES,
      },
    };
  };
  const size = (input: CoordinatorTurnJobInput) =>
    encoder.encode(canonicalJson(input)).length;
  let low = 0;
  let high = all.length;
  // Smallest drop count that fits; size is monotone in dropped messages.
  while (low < high) {
    const mid = (low + high) >> 1;
    if (size(make(mid)) <= COORDINATOR_INPUT_TARGET_BYTES) high = mid;
    else low = mid + 1;
  }
  return make(low);
}
