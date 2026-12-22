import {
  DOCUMENT_WRITE_ACTION,
  HTTP_DEFAULT_TIMEOUT_MS,
  HTTP_MAX_TIMEOUT_MS,
  HTTP_METHODS,
  HTTP_REQUEST_ACTION,
  MESSAGE_SEND_ACTION,
  workflowStepIssues,
  workflowStepSummary,
} from "@bakery/contracts/workflow-steps";

export { DOCUMENT_WRITE_ACTION, HTTP_REQUEST_ACTION, MESSAGE_SEND_ACTION };

export type ActionField =
  | "method"
  | "url"
  | "body"
  | "timeout"
  | "connection"
  | "channel"
  | "text"
  | "title"
  | "format"
  | "content";

export type ActionFields = Readonly<Partial<Record<ActionField, string>>>;

export type ActionProblem = Readonly<{ field: ActionField; sentence: string }>;

export const ACTION_STEPS: readonly string[] = [
  HTTP_REQUEST_ACTION,
  MESSAGE_SEND_ACTION,
  DOCUMENT_WRITE_ACTION,
];

export const ACTION_STEP_FIELDS: Readonly<
  Record<string, readonly ActionField[]>
> = {
  [HTTP_REQUEST_ACTION]: ["method", "url", "body", "timeout"],
  [MESSAGE_SEND_ACTION]: ["connection", "channel", "text"],
  [DOCUMENT_WRITE_ACTION]: ["title", "format", "content"],
};

export const NEW_ACTION_FIELDS: Readonly<Record<string, ActionFields>> = {
  [HTTP_REQUEST_ACTION]: { method: "GET", url: "", body: "", timeout: "" },
  [MESSAGE_SEND_ACTION]: { connection: "", channel: "", text: "" },
  [DOCUMENT_WRITE_ACTION]: { title: "", format: "markdown", content: "" },
};

export const ACTION_METHODS: readonly string[] = HTTP_METHODS;
export const ACTION_TIMEOUT_MAX_SECONDS = HTTP_MAX_TIMEOUT_MS / 1000;
export const ACTION_TIMEOUT_DEFAULT_SECONDS = HTTP_DEFAULT_TIMEOUT_MS / 1000;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const INPUT_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  [HTTP_REQUEST_ACTION]: new Set(["method", "url", "body", "timeoutMs"]),
  [MESSAGE_SEND_ACTION]: new Set([
    "connectionId",
    "resourceId",
    "channel",
    "text",
  ]),
  [DOCUMENT_WRITE_ACTION]: new Set(["title", "content", "format"]),
};

const literal = (value: unknown): string | null =>
  value === undefined
    ? ""
    : typeof value === "string" && !value.startsWith("$")
    ? value
    : null;

export const isActionStep = (uses: string): boolean =>
  Object.hasOwn(INPUT_KEYS, uses);

export function actionOfNode(
  uses: string,
  node: Readonly<Record<string, unknown>> | undefined,
): ActionFields | null {
  const keys = INPUT_KEYS[uses];
  if (keys === undefined) return null;
  const input = node?.with ?? {};
  if (!isPlainObject(input)) return null;
  if (Object.keys(input).some((key) => !keys.has(key))) return null;
  if (uses === HTTP_REQUEST_ACTION) {
    const method = literal(input.method);
    const url = literal(input.url);
    const body = literal(input.body);
    const timeout = input.timeoutMs;
    if (method === null || url === null || body === null) return null;
    if (timeout !== undefined && typeof timeout !== "number") return null;
    return {
      method: method === "" ? "GET" : method,
      url,
      body,
      timeout: timeout === undefined ? "" : String(timeout / 1000),
    };
  }
  if (uses === MESSAGE_SEND_ACTION) {
    const connection = literal(input.connectionId);
    const resource = literal(input.resourceId);
    const channel = literal(input.channel);
    const text = literal(input.text);
    if (
      connection === null || resource === null || channel === null ||
      text === null
    ) {
      return null;
    }
    return {
      connection: connection === "" && resource === ""
        ? ""
        : `${connection}/${resource}`,
      channel,
      text,
    };
  }
  const title = literal(input.title);
  const content = literal(input.content);
  const format = literal(input.format);
  if (title === null || content === null || format === null) return null;
  return { title, content, format: format === "" ? "markdown" : format };
}

const kept = (entries: readonly (readonly [string, unknown])[]) =>
  Object.fromEntries(entries.filter(([, value]) => value !== ""));

export function actionInput(
  uses: string,
  fields: ActionFields,
): Record<string, unknown> {
  if (uses === HTTP_REQUEST_ACTION) {
    const method = fields.method ?? "GET";
    const seconds = Number(fields.timeout ?? "");
    const timed = (fields.timeout ?? "").trim() !== "" &&
      Number.isFinite(seconds);
    const sendsBody = method !== "GET" && method !== "HEAD";
    return {
      ...kept([["method", method], ["url", fields.url ?? ""]]),
      ...(sendsBody ? kept([["body", fields.body ?? ""]]) : {}),
      ...(timed ? { timeoutMs: Math.round(seconds * 1000) } : {}),
    };
  }
  if (uses === MESSAGE_SEND_ACTION) {
    const [connectionId = "", resourceId = ""] = (fields.connection ?? "")
      .split("/");
    return kept([
      ["connectionId", connectionId],
      ["resourceId", resourceId],
      ["channel", fields.channel ?? ""],
      ["text", fields.text ?? ""],
    ]);
  }
  return kept([
    ["title", fields.title ?? ""],
    ["content", fields.content ?? ""],
    ["format", fields.format ?? "markdown"],
  ]);
}

export function sameAction(
  uses: string,
  left: ActionFields,
  right: ActionFields,
): boolean {
  return JSON.stringify(actionInput(uses, left)) ===
    JSON.stringify(actionInput(uses, right));
}

const FIELD_OF_INPUT: Readonly<Record<string, ActionField>> = {
  method: "method",
  url: "url",
  body: "body",
  timeoutMs: "timeout",
  connectionId: "connection",
  resourceId: "connection",
  channel: "channel",
  text: "text",
  title: "title",
  content: "content",
  format: "format",
};

export function actionProblems(
  uses: string,
  fields: ActionFields,
): readonly ActionProblem[] {
  const issues = workflowStepIssues({
    uses,
    with: actionInput(uses, fields),
  });
  const seen = new Set<ActionField>();
  const problems: ActionProblem[] = [];
  for (const issue of issues) {
    const at = issue.path.indexOf("with");
    const key = at === -1 ? undefined : issue.path[at + 1];
    const field = typeof key === "string" ? FIELD_OF_INPUT[key] : undefined;
    const placed = field ?? ACTION_STEP_FIELDS[uses]?.[0];
    if (placed === undefined || seen.has(placed)) continue;
    seen.add(placed);
    problems.push({ field: placed, sentence: issue.message });
  }
  const order = ACTION_STEP_FIELDS[uses] ?? [];
  return problems.sort((a, b) =>
    order.indexOf(a.field) - order.indexOf(b.field)
  );
}

export function actionSummary(
  uses: string,
  fields: ActionFields,
  channelNames: ReadonlyMap<string, string> = new Map(),
): string {
  const input = actionInput(uses, fields);
  const name = channelNames.get(fields.connection ?? "");
  return workflowStepSummary(
    uses,
    uses === MESSAGE_SEND_ACTION && name !== undefined
      ? { ...input, channel: `#${name}` }
      : input,
  );
}

export const isActionField = (field: string): field is ActionField =>
  Object.hasOwn(FIELD_OF_INPUT, field) || field === "connection" ||
  field === "timeout";
