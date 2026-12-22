import { z } from "zod";

export const HTTP_REQUEST_ACTION = "http.request";
export const MESSAGE_SEND_ACTION = "message.send";
export const DOCUMENT_WRITE_ACTION = "document.write";
export const WORKFLOW_DECISION_ACTION = "workflow.decision";

export const HTTP_MAX_REDIRECTS = 5;
export const HTTP_MAX_RESPONSE_BYTES = 262_144;
export const HTTP_MAX_REQUEST_BODY_BYTES = 65_536;
export const HTTP_DEFAULT_TIMEOUT_MS = 10_000;
export const HTTP_MAX_TIMEOUT_MS = 30_000;
export const HTTP_MAX_URL_LENGTH = 2048;
export const HTTP_MAX_HEADERS = 20;
export const HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
] as const;
export const HTTP_FORBIDDEN_HEADERS: ReadonlySet<string> = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "proxy-authorization",
  "te",
  "trailer",
  "keep-alive",
]);

export const MESSAGE_MAX_TEXT_LENGTH = 3000;
export const MESSAGE_DEFAULT_TOOL = Object.freeze({
  id: "slack.message.post",
  version: 1,
});

export const DOCUMENT_MAX_TITLE_LENGTH = 200;
export const DOCUMENT_MAX_CONTENT_BYTES = 262_144;
export const DOCUMENT_FORMATS = ["markdown", "text"] as const;

export const WORKFLOW_DECISION_MAX_REASON_LENGTH = 500;
export const SWITCH_DEFAULT_ARM = "default";
export const SWITCH_DECISION_STEP = "matched";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

export const HttpRequestHeadersSchema = z.record(
  z.string().regex(HEADER_NAME).describe(
    "Header name, such as Accept or X-Request-Id; Host, Content-Length and the connection headers are set by Bakery.",
  ),
  z.string().max(4096).describe("Header value, sent as written."),
).refine((headers) => Object.keys(headers).length <= HTTP_MAX_HEADERS, {
  message: `A request sends at most ${HTTP_MAX_HEADERS} headers.`,
}).refine(
  (headers) =>
    Object.keys(headers).every((name) =>
      !HTTP_FORBIDDEN_HEADERS.has(name.toLowerCase())
    ),
  { message: "Bakery sets the Host, Content-Length and connection headers." },
).describe("Extra request headers, by name.");

export const HttpRequestStepInputSchema = z.object({
  method: z.enum(HTTP_METHODS).optional().describe(
    "HTTP method; GET when left out.",
  ),
  url: z.string().min(1).max(HTTP_MAX_URL_LENGTH).url().refine(
    (url) => url.startsWith("https://"),
    { message: "The address must start with https://." },
  ).describe(
    "The https address to call. It must point at a public address; private and local networks are refused, also after a redirect.",
  ),
  headers: HttpRequestHeadersSchema.optional(),
  body: z.string().max(HTTP_MAX_REQUEST_BODY_BYTES).optional().describe(
    `Request body sent as written, at most ${HTTP_MAX_REQUEST_BODY_BYTES} bytes; not sent with GET or HEAD.`,
  ),
  timeoutMs: z.number().int().min(1000).max(HTTP_MAX_TIMEOUT_MS).optional()
    .describe(
      `Longest the whole call may take, redirects included, in milliseconds; ${HTTP_DEFAULT_TIMEOUT_MS} when left out, at most ${HTTP_MAX_TIMEOUT_MS}.`,
    ),
}).strict().superRefine((input, context) => {
  const method = input.method ?? "GET";
  if (input.body !== undefined && (method === "GET" || method === "HEAD")) {
    context.addIssue({
      code: "custom",
      path: ["body"],
      message: `A ${method} request cannot send a body.`,
    });
  }
  if (
    input.body !== undefined &&
    new TextEncoder().encode(input.body).byteLength >
      HTTP_MAX_REQUEST_BODY_BYTES
  ) {
    context.addIssue({
      code: "custom",
      path: ["body"],
      message: `The body is longer than ${HTTP_MAX_REQUEST_BODY_BYTES} bytes.`,
    });
  }
}).describe(
  "Input of an http.request step after its values are resolved: the method, the https address, headers, body and time limit.",
);
export type HttpRequestStepInput = z.output<typeof HttpRequestStepInputSchema>;

export const MessageSendStepInputSchema = z.object({
  connectionId: z.string().regex(UUID).describe(
    "The integration connection the message is sent through, such as the organization's Slack workspace.",
  ),
  resourceId: z.string().regex(UUID).describe(
    "The connected resource of that connection the message goes to, such as the Slack workspace resource.",
  ),
  channel: z.string().min(1).max(80).describe(
    "The channel or conversation id the message is posted in, such as C024BE91L.",
  ),
  text: z.string().trim().min(1).max(MESSAGE_MAX_TEXT_LENGTH).describe(
    `The message text, 1 to ${MESSAGE_MAX_TEXT_LENGTH} characters, sent as written.`,
  ),
}).strict().describe(
  "Input of a message.send step after its values are resolved: the connection, its resource, the channel and the text.",
);
export type MessageSendStepInput = z.output<typeof MessageSendStepInputSchema>;

export const DocumentWriteStepInputSchema = z.object({
  title: z.string().trim().min(1).max(DOCUMENT_MAX_TITLE_LENGTH).describe(
    `The document title, 1 to ${DOCUMENT_MAX_TITLE_LENGTH} characters.`,
  ),
  content: z.string().min(1).max(DOCUMENT_MAX_CONTENT_BYTES).describe(
    `The document body, at most ${DOCUMENT_MAX_CONTENT_BYTES} bytes.`,
  ),
  format: z.enum(DOCUMENT_FORMATS).optional().describe(
    "How the body is read: markdown, the default, or plain text.",
  ),
}).strict().superRefine((input, context) => {
  if (
    new TextEncoder().encode(input.content).byteLength >
      DOCUMENT_MAX_CONTENT_BYTES
  ) {
    context.addIssue({
      code: "custom",
      path: ["content"],
      message:
        `The document is longer than ${DOCUMENT_MAX_CONTENT_BYTES} bytes.`,
    });
  }
}).describe(
  "Input of a document.write step after its values are resolved: the title, the body and its format.",
);
export type DocumentWriteStepInput = z.output<
  typeof DocumentWriteStepInputSchema
>;

type StepSettings = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shown(value: unknown, fallback: string): string {
  if (typeof value !== "string" || value.trim() === "") return fallback;
  const text = value.trim();
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function hostOf(url: unknown): string {
  if (typeof url !== "string") return "an address not set yet";
  if (url.includes("$")) return "the address from an earlier step";
  try {
    return new URL(url).host || "an address not set yet";
  } catch {
    return "an address not set yet";
  }
}

export function workflowStepSummary(action: string, settings: unknown): string {
  const values: StepSettings = isRecord(settings) ? settings : {};
  switch (action) {
    case HTTP_REQUEST_ACTION:
      return `Sends a ${
        typeof values.method === "string" ? values.method : "GET"
      } request to ${hostOf(values.url)} and keeps the answer.`;
    case MESSAGE_SEND_ACTION:
      return `Posts "${shown(values.text, "a message not written yet")}" in ${
        shown(values.channel, "a channel not chosen yet")
      }.`;
    case DOCUMENT_WRITE_ACTION:
      return `Writes the ${
        values.format === "text" ? "text" : "markdown"
      } document "${shown(values.title, "untitled")}".`;
    case WORKFLOW_DECISION_ACTION:
      return `Records why the run took the ${
        shown(values.matched, "chosen")
      } path.`;
    default:
      return "";
  }
}

export type WorkflowStepIssue = Readonly<{
  path: readonly (string | number)[];
  code: string;
  message: string;
}>;

const STEP_INPUTS: Readonly<
  Record<string, Readonly<{ schema: z.ZodType; code: string; noun: string }>>
> = {
  [HTTP_REQUEST_ACTION]: {
    schema: HttpRequestStepInputSchema,
    code: "http_request_input_invalid",
    noun: "HTTP request",
  },
  [MESSAGE_SEND_ACTION]: {
    schema: MessageSendStepInputSchema,
    code: "message_send_input_invalid",
    noun: "Send message",
  },
  [DOCUMENT_WRITE_ACTION]: {
    schema: DocumentWriteStepInputSchema,
    code: "document_write_input_invalid",
    noun: "Write document",
  },
};

const FIELD_NAMES: Readonly<Record<string, string>> = {
  url: "the address",
  method: "the method",
  headers: "the headers",
  body: "the body",
  timeoutMs: "the time limit",
  connectionId: "the connection",
  resourceId: "the connected resource",
  channel: "the channel",
  text: "the message text",
  title: "the title",
  content: "the document body",
  format: "the format",
};

function issueMessage(
  noun: string,
  issue: z.core.$ZodIssue,
  settings: Record<string, unknown>,
): string {
  const field = String(issue.path[0] ?? "");
  const name = FIELD_NAMES[field] ?? field;
  if (issue.code === "invalid_type" && !Object.hasOwn(settings, field)) {
    return `The ${noun} step is missing ${name}.`;
  }
  if (issue.code === "unrecognized_keys") {
    return `The ${noun} step has a setting it does not know: ${
      issue.keys.join(", ")
    }.`;
  }
  if (issue.code === "custom") return issue.message;
  return `The ${noun} step has an invalid value for ${name}: ${issue.message}`;
}

function walkSteps(
  value: unknown,
  path: readonly (string | number)[],
  depth: number,
  visit: (
    step: Record<string, unknown>,
    path: readonly (string | number)[],
  ) => void,
): void {
  if (depth > 64) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      walkSteps(item, [...path, index], depth + 1, visit)
    );
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value["uses"] === "string") visit(value, path);
  for (const [key, entry] of Object.entries(value)) {
    walkSteps(entry, [...path, key], depth + 1, visit);
  }
}

export function workflowStepIssues(definition: unknown): WorkflowStepIssue[] {
  const issues: WorkflowStepIssue[] = [];
  walkSteps(definition, [], 0, (step, path) => {
    const known = STEP_INPUTS[step["uses"] as string];
    if (known === undefined) return;
    const settings = step["with"];
    if (!isRecord(settings)) {
      issues.push({
        path: [...path, "with"],
        code: known.code,
        message: `The ${known.noun} step has no settings yet.`,
      });
      return;
    }
    const literal = Object.fromEntries(
      Object.entries(settings).filter(([, value]) =>
        !JSON.stringify(value ?? null).includes('"$')
      ),
    );
    const parsed = known.schema.safeParse(literal);
    if (parsed.success) return;
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (
        typeof field === "string" && !Object.hasOwn(literal, field) &&
        Object.hasOwn(settings, field)
      ) continue;
      issues.push({
        path: [
          ...path,
          "with",
          ...issue.path.map((part) =>
            typeof part === "number" ? part : String(part)
          ),
        ],
        code: known.code,
        message: issueMessage(known.noun, issue, settings),
      });
    }
  });
  return issues;
}

export function switchDecisionReason(
  arm: string,
  condition: unknown,
): string {
  const reason = arm === SWITCH_DEFAULT_ARM
    ? "No case matched, so the default path ran."
    : `Case ${arm} matched because ${
      (typeof condition === "string" ? condition : JSON.stringify(condition))
        .replaceAll("$", "")
    } held.`;
  return reason.length > WORKFLOW_DECISION_MAX_REASON_LENGTH
    ? `${reason.slice(0, WORKFLOW_DECISION_MAX_REASON_LENGTH - 3)}...`
    : reason;
}
