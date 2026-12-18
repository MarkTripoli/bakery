import { z } from "zod";

/**
 * A workflow version's starts (one engine O8).
 *
 * A start is what makes a version runnable without a person: an event matcher
 * or a schedule, authored and exported with the version. It is data and never
 * an expression, for the same reason an automation's trigger is: reviewable,
 * diffable, and impossible to smuggle a predicate through.
 *
 * Starts sit beside the version's specification rather than inside it, so the
 * digest a version was published under covers only what executes and every
 * already-published version stays valid. They are switched on by publishing the
 * version and by nothing else: no conversation, skill or agent can activate a
 * start on a version that is not the one in use.
 */

export const WORKFLOW_START_EVENT_KINDS = Object.freeze(
  [
    "work_item.opened",
    "work_item.edited",
    "work_item.closed",
    "work_item.reopened",
    "work_item.labeled",
    "work_item.unlabeled",
    "change_request.opened",
    "change_request.updated",
    "change_request.closed",
    "change_request.reopened",
    "change_request.ready",
    "check.completed",
  ] as const,
);

/** A filter value: equality on a named field of the event's neutral projection. */
export const WorkflowStartFilterValueSchema = z.union([
  z.string().max(512).describe("Text a field must equal."),
  z.number().describe("Number a field must equal."),
  z.boolean().describe("Whether a field must be true or false."),
]).describe(
  "Value a field of the event's neutral projection must equal for the start to match.",
);

/** At most this many field comparisons per start, so matching stays cheap. */
export const WORKFLOW_START_FILTER_MAX_FIELDS = 16;

/** At most this many starts per version, so a version cannot become a fan-out. */
export const WORKFLOW_START_MAX = 16;

const startId = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/)
  .describe(
    "Stable identifier of the start within its version, lowercase letters, digits and hyphens.",
  );

export const WorkflowStartEventValueSchema = z.enum(["repositoryId"]).describe(
  "Value the firing event supplies: repositoryId is the Bakery repository the event arrived on.",
);

const eventStartSchema = z.object({
  kind: z.literal("event").describe(
    "This start fires when a matching event arrives.",
  ),
  eventKind: z.string().min(1).max(120).describe(
    "Provider-neutral event kind to match, for example work_item.ready. It is never a provider's own event name.",
  ),
  filter: z.record(
    z.string().min(1).max(120).describe(
      "Field of the event's neutral projection to compare.",
    ),
    WorkflowStartFilterValueSchema,
  )
    .refine(
      (filter) =>
        Object.keys(filter).length <= WORKFLOW_START_FILTER_MAX_FIELDS,
      {
        message: `At most ${WORKFLOW_START_FILTER_MAX_FIELDS} filter fields.`,
      },
    )
    .describe(
      "Equality filters on fields of the neutral event projection; an empty object matches every event of the kind.",
    ),
  inputsFromEvent: z.record(
    z.string().min(1).max(120).describe(
      "Name of one workflow input the event supplies.",
    ),
    WorkflowStartEventValueSchema,
  )
    .refine(
      (inputs) =>
        Object.keys(inputs).length <= WORKFLOW_START_FILTER_MAX_FIELDS,
      {
        message:
          `At most ${WORKFLOW_START_FILTER_MAX_FIELDS} inputs from the event.`,
      },
    )
    .optional()
    .describe(
      "Inputs of each run this start fires that take their value from the event that fired it, by input name. They are set over the start's static inputs. Omitted means none.",
    ),
}).strict().describe(
  "An event matcher: fire this version when an event of the named kind matches every filter.",
);

const scheduleStartSchema = z.object({
  kind: z.literal("schedule").describe(
    "This start fires on a clock rather than on an event.",
  ),
  cron: z.string().min(1).max(120).describe(
    "Five-field cron expression in the canonical form the schedule parser stores.",
  ),
  timezone: z.string().min(1).max(64).describe(
    "IANA timezone the expression is read in.",
  ),
}).strict().describe(
  "A clock start: fire this version on the named schedule in the named zone.",
);

export const WORKFLOW_START_FIELD_TYPES = Object.freeze(
  ["text", "longText", "email", "number", "yesNo"] as const,
);
export type WorkflowStartFieldType =
  (typeof WORKFLOW_START_FIELD_TYPES)[number];

export const WORKFLOW_START_MAX_FIELDS = 20;

export const WorkflowStartFieldSchema = z.object({
  name: z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_]*$/).describe(
    "Name of the workflow input this field fills, letters, digits and underscores, starting with a letter.",
  ),
  label: z.string().min(1).max(120).describe(
    "Words a person filling the form, or a developer reading the webhook settings, sees for this field.",
  ),
  type: z.enum(WORKFLOW_START_FIELD_TYPES).describe(
    "Kind of value the field takes: one line of text, several lines, an email address, a number, or yes or no.",
  ),
  required: z.boolean().describe(
    "Whether a submission or delivery without this field is refused.",
  ),
}).strict().describe(
  "One typed field a form shows or a webhook body carries, and the workflow input it fills.",
);
export type WorkflowStartField = z.output<typeof WorkflowStartFieldSchema>;

const startFields = z.array(WorkflowStartFieldSchema)
  .max(WORKFLOW_START_MAX_FIELDS)
  .refine(
    (fields) =>
      new Set(fields.map((field) => field.name)).size === fields.length,
    { message: "Field names must be unique within a start." },
  )
  .describe("Typed fields of a start, each with a different name.");

const addressKey = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).describe(
  "Random key the start's public address is derived from; replacing it retires the old address and signing secret.",
);

const webhookStartSchema = z.object({
  kind: z.literal("webhook").describe(
    "This start fires when a signed request arrives at the start's own web address.",
  ),
  key: addressKey,
  fields: startFields.describe(
    "Fields of the JSON body the start reads into workflow inputs; other body fields are ignored.",
  ),
}).strict().describe(
  "A webhook start: fire this version when a request signed with the start's secret arrives at its address.",
);

const formStartSchema = z.object({
  kind: z.literal("form").describe(
    "This start fires when a person submits the start's hosted form.",
  ),
  key: addressKey,
  title: z.string().min(1).max(120).describe(
    "Title the hosted form shows, which also names the trigger on the canvas.",
  ),
  fields: startFields.refine((fields) => fields.length > 0, {
    message: "A form has at least one field.",
  }).describe("Fields the hosted form shows, in order."),
}).strict().describe(
  "A form start: fire this version when a person submits the hosted form at the start's address.",
);

/** The most a run one start fires may spend; a run budget is decimal USD. */
export const WORKFLOW_START_MAX_BUDGET_USD = 10_000;

/** The most the inputs of one start may weigh once written as JSON. */
export const WORKFLOW_START_MAX_INPUT_BYTES = 16_000;

export const WorkflowStartSchema = z.object({
  id: startId,
  inputs: z.record(
    z.string().min(1).max(120).describe("Name of one workflow input."),
    z.json().describe("Value of that input, any JSON."),
  )
    .refine(
      (inputs) =>
        new TextEncoder().encode(JSON.stringify(inputs)).byteLength <=
          WORKFLOW_START_MAX_INPUT_BYTES,
      {
        message:
          `Inputs weigh at most ${WORKFLOW_START_MAX_INPUT_BYTES} bytes.`,
      },
    )
    .optional()
    .describe(
      "Inputs of each run this start fires, by name, as the workflow declares them. Static data, never an expression. Omitted means none, which a workflow that requires an input refuses at start with a stable code on the firing.",
    ),
  budgetUsd: z.number().min(0).max(WORKFLOW_START_MAX_BUDGET_USD).optional()
    .describe(
      "Budget in USD of each run this start fires. Omitted means 0, which a workflow with a model step refuses at start, so a start that needs a model must name one.",
    ),
  on: z.discriminatedUnion("kind", [
    eventStartSchema,
    scheduleStartSchema,
    webhookStartSchema,
    formStartSchema,
  ])
    .describe("What makes this start fire."),
}).strict().describe(
  "One start of a workflow version: an identifier and an event matcher, a schedule, a webhook or a hosted form.",
);
export type WorkflowStart = z.output<typeof WorkflowStartSchema>;

export const WorkflowStartRefusalReasonSchema = z.enum([
  "start_event_kind_unknown",
  "start_filter_key_unsupported",
  "start_filter_value_type",
  "start_schedule_cron_invalid",
  "start_schedule_timezone_invalid",
  "start_schedule_repository_missing",
  "start_repository_missing",
]).describe(
  "Why a start was refused on save or publish: an event kind no source emits, a filter field the kind does not declare or of the wrong type, a schedule the scheduler cannot read, or a schedule, webhook or form start whose static inputs name no repository UUID, since every run such a start fires runs on one repository.",
);
export type WorkflowStartRefusalReason = z.output<
  typeof WorkflowStartRefusalReasonSchema
>;

export const WorkflowStartsSchema = z.array(WorkflowStartSchema).max(
  WORKFLOW_START_MAX,
).refine(
  (starts) => new Set(starts.map((start) => start.id)).size === starts.length,
  { message: "Start identifiers must be unique within a version." },
).describe(
  `The starts of one workflow version, at most ${WORKFLOW_START_MAX}, each with a unique identifier.`,
);
export type WorkflowStarts = z.output<typeof WorkflowStartsSchema>;

export const WorkflowStartFormSchema = z.object({
  title: z.string().min(1).max(120).describe(
    "Title the hosted form shows above its fields.",
  ),
  fields: z.array(WorkflowStartFieldSchema).max(WORKFLOW_START_MAX_FIELDS)
    .describe("Fields the hosted form shows, in order."),
}).strict().describe(
  "What a hosted form shows a person who opens its address: the title and typed fields, and nothing about the workflow or organization behind it.",
);
export type WorkflowStartForm = z.output<typeof WorkflowStartFormSchema>;

export const WorkflowStartSubmissionSchema = z.object({
  submissionId: z.uuid().describe(
    "Identifier the form page chose once for this submission, so sending it twice starts one run.",
  ),
  values: z.record(
    z.string().min(1).max(64).describe("Name of one form field."),
    z.union([
      z.string().max(10_000).describe("Text the person typed."),
      z.number().describe("Number the person entered."),
      z.boolean().describe("Yes or no the person chose."),
    ]).describe(
      "Value the person entered for that field.",
    ),
  ).describe("Values the person entered, by field name."),
}).strict().describe(
  "One submission of a hosted form: its one-time identifier and the values entered.",
);
export type WorkflowStartSubmission = z.output<
  typeof WorkflowStartSubmissionSchema
>;

export const WorkflowStartReceiptSchema = z.object({
  status: z.enum(["started", "duplicate", "failed"]).describe(
    "What came of the delivery: a run started, the same delivery already started one, or the start could not start a run.",
  ),
  code: z.string().max(120).optional().describe(
    "Stable reason a start could not start a run, present only when status is failed.",
  ),
}).strict().describe(
  "Answer to a webhook delivery or form submission that reached a live start.",
);
export type WorkflowStartReceipt = z.output<typeof WorkflowStartReceiptSchema>;

/** A version that starts nothing, which is what every version begins as. */
export const NO_STARTS: WorkflowStarts = [];
