import type { ContractOutput } from "@bakery/contracts/contracts";

/**
 * What the session thread draws, decided here and nowhere else, so the grouping
 * rules of the binding design (#405) are plain functions a unit test can hold.
 * Nothing in this file knows about React.
 */
export type SessionFeedItem = ContractOutput<"SessionFeedItem">;

/** Statuses that start or pause a session: a line, not the end of it. */
const STEP_STATUSES = new Set(["starting", "active", "waiting"]);

export type SessionEnd = Readonly<{
  outcome: "completed" | "failed" | "cancelled";
  reason: string | null;
  occurredAt: string;
}>;

export type SessionStep =
  | Readonly<{
    kind: "tool";
    id: string;
    name: string;
    phase: "started" | "completed" | "failed";
    occurredAt: string;
  }>
  | Readonly<{
    kind: "file";
    id: string;
    path: string;
    change: "created" | "modified" | "deleted" | "renamed";
    occurredAt: string;
  }>
  | Readonly<{
    kind: "output";
    id: string;
    text: string;
    lines: number;
    errors: boolean;
    occurredAt: string;
  }>
  | Readonly<{
    kind: "artifact";
    id: string;
    artifactId: string;
    name: string;
    version: number | null;
    occurredAt: string;
  }>
  | Readonly<{
    kind: "status";
    id: string;
    status: "starting" | "active" | "waiting";
    occurredAt: string;
  }>
  | Readonly<{ kind: "redacted"; id: string; occurredAt: string }>
  | Readonly<{
    kind: "said";
    id: string;
    text: string;
    reasoning?: StepReasoning | null;
    occurredAt: string;
  }>
  | Readonly<{
    kind: "reasoning";
    id: string;
    reasoning: StepReasoning;
    occurredAt: string;
  }>
  | Readonly<{
    kind: "used";
    id: string;
    tool: string;
    target: string | null;
    detail: string;
    occurredAt: string;
  }>
  | Readonly<{
    kind: "result";
    id: string;
    text: string;
    failed: boolean;
    reasoning?: StepReasoning | null;
    occurredAt: string;
  }>
  | Readonly<{ kind: "unreadable"; id: string; occurredAt: string }>;

export type StepReasoning = Readonly<{
  text: string;
  durationMs: number | null;
}>;

export type SessionUsage = Readonly<{
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}>;

export type SessionTurn = Readonly<{
  /** The message that opened the turn; null for work before the first one. */
  message: SessionFeedItem | null;
  /** A delivery receipt for this person message was in the feed. */
  receipt: boolean;
  steps: readonly SessionStep[];
  usage: SessionUsage | null;
  counts: Readonly<{ steps: number; files: number; failed: number }>;
}>;

export type SessionThreadModel = Readonly<{
  turns: readonly SessionTurn[];
  end: SessionEnd | null;
}>;

type MutableTurn = {
  message: SessionFeedItem | null;
  receipt: boolean;
  steps: SessionStep[];
  usage: { inputTokens: number; outputTokens: number; costUsd: number } | null;
};

const numberOf = (value: string | null | undefined): number => {
  const parsed = Number(value ?? "0");
  return Number.isFinite(parsed) ? parsed : 0;
};

function stepOf(item: SessionFeedItem): SessionStep | null {
  if (item.redacted) {
    return { kind: "redacted", id: item.id, occurredAt: item.occurredAt };
  }
  switch (item.kind) {
    case "tool":
      return item.tool
        ? {
          kind: "tool",
          id: item.id,
          name: item.tool.name,
          phase: item.tool.phase,
          occurredAt: item.occurredAt,
        }
        : null;
    case "file_change":
      return item.fileChange
        ? {
          kind: "file",
          id: item.id,
          path: item.fileChange.path,
          change: item.fileChange.change,
          occurredAt: item.occurredAt,
        }
        : null;
    case "terminal":
      return item.terminal
        ? {
          kind: "output",
          id: item.id,
          text: item.terminal.text,
          lines: item.terminal.text.split("\n").length,
          errors: item.terminal.stream === "stderr",
          occurredAt: item.occurredAt,
        }
        : null;
    case "artifact":
      return item.artifact
        ? {
          kind: "artifact",
          id: item.id,
          artifactId: item.artifact.artifactId,
          name: item.artifact.name,
          version: item.artifact.version,
          occurredAt: item.occurredAt,
        }
        : null;
    default:
      return null;
  }
}

/**
 * Appends a step, folding it into the one before when they are the same thing:
 * a tool's started and finished events (one call id) are one line that takes
 * the latest phase, and consecutive terminal items are one block of output.
 */
function appendStep(
  steps: SessionStep[],
  step: SessionStep,
  callIds: Map<string, number>,
  callId: string | null,
): void {
  if (step.kind === "tool" && callId !== null) {
    const at = callIds.get(callId);
    if (at !== undefined) {
      steps[at] = { ...step, id: steps[at].id };
      return;
    }
    callIds.set(callId, steps.length);
  }
  const previous = steps.at(-1);
  if (step.kind === "output" && previous?.kind === "output") {
    const text = `${previous.text}\n${step.text}`;
    steps[steps.length - 1] = {
      ...previous,
      text,
      lines: text.split("\n").length,
      errors: previous.errors || step.errors,
      occurredAt: step.occurredAt,
    };
    return;
  }
  steps.push(step);
}

/**
 * Groups the feed the way a reader thinks about it (the binding design):
 * a turn starts at every message, and every other item up to the next message
 * is that message's work; a delivery receipt annotates the person message it
 * follows; usage is a total for the turn, not a step; and a finished, failed or
 * interrupted status ends the session instead of being a line. Work before the
 * first message keeps a turn with no message, shown under "Session started".
 */
export function buildSessionThread(
  items: readonly SessionFeedItem[],
): SessionThreadModel {
  const turns: MutableTurn[] = [];
  const callIdsByTurn = new Map<MutableTurn, Map<string, number>>();
  let end: SessionEnd | null = null;
  const turnFor = (): MutableTurn => {
    const current = turns.at(-1);
    if (current) return current;
    const created: MutableTurn = {
      message: null,
      receipt: false,
      steps: [],
      usage: null,
    };
    turns.push(created);
    return created;
  };
  for (const item of items) {
    if (item.kind === "message" && !item.redacted) {
      turns.push({ message: item, receipt: false, steps: [], usage: null });
      continue;
    }
    if (item.kind === "delivered_input") {
      const current = turns.at(-1);
      if (current?.message && current.steps.length === 0) {
        current.receipt = true;
      }
      continue;
    }
    if (item.kind === "status" && item.status) {
      const to = item.status.toStatus;
      if (STEP_STATUSES.has(to)) {
        const turn = turnFor();
        turn.steps.push({
          kind: "status",
          id: item.id,
          status: to as "starting" | "active" | "waiting",
          occurredAt: item.occurredAt,
        });
      } else {
        end = {
          outcome: to === "finished"
            ? "completed"
            : to === "failed"
            ? "failed"
            : "cancelled",
          reason: item.status.reason,
          occurredAt: item.occurredAt,
        };
      }
      continue;
    }
    if (item.kind === "usage" && item.usage) {
      const turn = turnFor();
      const total = turn.usage ??
        { inputTokens: 0, outputTokens: 0, costUsd: 0 };
      total.inputTokens += numberOf(item.usage.inputTokens);
      total.outputTokens += numberOf(item.usage.outputTokens);
      total.costUsd += numberOf(item.usage.costUsd);
      turn.usage = total;
      continue;
    }
    const step = stepOf(item);
    if (!step) continue;
    const turn = turnFor();
    let callIds = callIdsByTurn.get(turn);
    if (!callIds) {
      callIds = new Map();
      callIdsByTurn.set(turn, callIds);
    }
    appendStep(
      turn.steps,
      step,
      callIds,
      item.kind === "tool" ? item.tool?.callId ?? null : null,
    );
  }
  return {
    turns: turns.map((turn) => ({
      ...turn,
      counts: {
        steps: turn.steps.length,
        files: turn.steps.filter((step) => step.kind === "file").length,
        failed:
          turn.steps.filter((step) =>
            step.kind === "tool" && step.phase === "failed"
          ).length,
      },
    })),
    end,
  };
}

export type ArchivedOutputRead = Readonly<{
  stream: Readonly<{
    streamId: string;
    closed: boolean;
    createdAt: string;
    archivedAt: string | null;
  }>;
  batches: readonly Readonly<{
    parts: readonly Readonly<{ channel: string; text: string }>[];
  }>[];
}>;

type StreamRecord = Readonly<Record<string, unknown>>;

const recordOf = (value: unknown): StreamRecord | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as StreamRecord
    : null;

function parsedLine(line: string): StreamRecord | null {
  try {
    return recordOf(JSON.parse(line));
  } catch {
    return null;
  }
}

const contentOf = (record: StreamRecord): readonly StreamRecord[] => {
  const content = recordOf(record.message)?.content;
  return Array.isArray(content)
    ? content.flatMap((block) => {
      const value = recordOf(block);
      return value ? [value] : [];
    })
    : [];
};

const TARGET_LIMIT = 60;

const TARGET_FIELDS = [
  "file_path",
  "path",
  "notebook_path",
  "command",
  "pattern",
  "url",
  "query",
  "description",
] as const;

function toolTarget(input: unknown): string | null {
  const fields = recordOf(input);
  if (!fields) return null;
  for (const field of TARGET_FIELDS) {
    const value = fields[field];
    if (typeof value === "string" && value.trim() !== "") {
      const line = value.split("\n")[0];
      return line.length > TARGET_LIMIT
        ? `${line.slice(0, TARGET_LIMIT - 1)}…`
        : line;
    }
  }
  return null;
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block) => {
    const value = recordOf(block);
    return value && typeof value.text === "string" ? [value.text] : [];
  }).join("\n");
}

type AgentStreamPart =
  | Readonly<{ kind: "said"; text: string; reasoning: StepReasoning | null }>
  | Readonly<{ kind: "reasoning"; reasoning: StepReasoning }>
  | Readonly<{
    kind: "used";
    callId: string | null;
    tool: string;
    target: string | null;
    input: string;
  }>
  | Readonly<{
    kind: "result";
    text: string;
    failed: boolean;
    reasoning: StepReasoning | null;
  }>
  | Readonly<{ kind: "unreadable" }>;

export type AgentStreamReading = Readonly<{
  parts: readonly AgentStreamPart[];
  outputs: ReadonlyMap<string, string>;
  durationMs: number | null;
}>;

type StreamReader = {
  parts: AgentStreamPart[];
  outputs: Map<string, string>;
  durationMs: number | null;
  answer: string | null;
  answerFailed: boolean;
  thoughts: string[];
  turnStartedAt: number | null;
};

function noteRecordTime(record: StreamRecord, reader: StreamReader): void {
  if (reader.turnStartedAt !== null) return;
  const at = recordTime(record);
  if (at !== null) reader.turnStartedAt = at;
}

function recordTime(record: StreamRecord): number | null {
  if (typeof record.timestamp !== "string") return null;
  const at = Date.parse(record.timestamp);
  return Number.isFinite(at) ? at : null;
}

function noteThinking(reader: StreamReader, text: unknown): void {
  if (typeof text === "string" && text.trim() !== "") {
    reader.thoughts.push(text.trim());
  }
}

function takeReasoning(
  reader: StreamReader,
  record: StreamRecord | null,
): StepReasoning | null {
  if (reader.thoughts.length === 0) {
    reader.turnStartedAt = null;
    return null;
  }
  const endedAt = record === null ? null : recordTime(record);
  const reasoning = {
    text: reader.thoughts.join("\n\n"),
    durationMs: endedAt !== null && reader.turnStartedAt !== null
      ? Math.max(0, endedAt - reader.turnStartedAt)
      : null,
  };
  reader.thoughts = [];
  reader.turnStartedAt = null;
  return reasoning;
}

function pushSaid(
  reader: StreamReader,
  record: StreamRecord,
  text: string,
): void {
  reader.parts.push({
    kind: "said",
    text,
    reasoning: takeReasoning(reader, record),
  });
}

function flushReasoning(reader: StreamReader): void {
  const reasoning = takeReasoning(reader, null);
  if (reasoning !== null) reader.parts.push({ kind: "reasoning", reasoning });
}

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

function lastAnswerAt(parts: readonly AgentStreamPart[], text: string): number {
  const at = parts.map((part) => part.kind === "said" && part.text === text)
    .lastIndexOf(true);
  if (at < 0) return -1;
  return parts.slice(at + 1).some((part) => part.kind === "used") ? -1 : at;
}

function settleResult(
  reader: StreamReader,
  text: string,
  failed: boolean,
): void {
  const at = lastAnswerAt(reader.parts, text);
  const previous = reader.parts[at];
  if (at < 0 || previous?.kind !== "said") {
    flushReasoning(reader);
    reader.parts.push({ kind: "result", text, failed, reasoning: null });
  } else {
    reader.parts[at] = {
      kind: "result",
      text,
      failed,
      reasoning: previous.reasoning,
    };
  }
}

function readClaudeRecord(record: StreamRecord, reader: StreamReader): void {
  if (record.type === "assistant") {
    noteRecordTime(record, reader);
    for (const block of contentOf(record)) {
      if (block.type === "thinking") {
        noteThinking(reader, block.thinking);
      } else if (block.type === "text" && typeof block.text === "string") {
        if (block.text.trim() !== "") {
          pushSaid(reader, record, block.text);
        }
      } else if (block.type === "tool_use" && typeof block.name === "string") {
        reader.parts.push({
          kind: "used",
          callId: typeof block.id === "string" ? block.id : null,
          tool: block.name,
          target: toolTarget(block.input),
          input: JSON.stringify(block.input ?? {}, null, 2),
        });
      }
    }
  } else if (record.type === "user") {
    for (const block of contentOf(record)) {
      if (
        block.type === "tool_result" && typeof block.tool_use_id === "string"
      ) {
        reader.outputs.set(block.tool_use_id, toolResultText(block.content));
      }
    }
  } else if (record.type === "result") {
    if (typeof record.result === "string" && record.result.trim() !== "") {
      settleResult(reader, record.result, record.is_error === true);
    }
    if (typeof record.duration_ms === "number") {
      reader.durationMs = record.duration_ms;
    }
  }
}

type CodexUse = Readonly<{
  tool: string;
  target: string | null;
  input: unknown;
  output: string;
}>;

function codexUse(item: StreamRecord): CodexUse | null {
  switch (item.type) {
    case "command_execution":
      return {
        tool: "shell",
        target: toolTarget({ command: item.command }),
        input: { command: item.command, exit_code: item.exit_code },
        output: textOf(item.aggregated_output),
      };
    case "file_change": {
      const paths = Array.isArray(item.changes)
        ? item.changes.flatMap((change) => {
          const path = recordOf(change)?.path;
          return typeof path === "string" ? [path] : [];
        })
        : [];
      return {
        tool: "file_change",
        target: toolTarget({ path: paths[0] }),
        input: { changes: item.changes ?? [] },
        output: "",
      };
    }
    case "mcp_tool_call": {
      const result = recordOf(item.result);
      const error = recordOf(item.error);
      return {
        tool: [item.server, item.tool].filter((part) =>
          typeof part === "string" && part !== ""
        ).join("."),
        target: toolTarget(item.arguments),
        input: item.arguments ?? {},
        output: error ? textOf(error.message) : toolResultText(result?.content),
      };
    }
    case "web_search":
      return {
        tool: "web_search",
        target: toolTarget({ query: item.query }),
        input: { query: item.query },
        output: "",
      };
    default:
      return null;
  }
}

function readCodexRecord(record: StreamRecord, reader: StreamReader): void {
  if (record.type !== "item.completed") return;
  const item = recordOf(record.item);
  if (!item) return;
  if (item.type === "agent_message") {
    const text = textOf(item.text);
    if (text.trim() !== "") {
      pushSaid(reader, record, text);
      reader.answer = text;
    }
    return;
  }
  const use = codexUse(item);
  if (use === null || use.tool === "") return;
  const callId = typeof item.id === "string" ? item.id : null;
  if (callId !== null && use.output !== "") {
    reader.outputs.set(callId, use.output);
  }
  reader.parts.push({
    kind: "used",
    callId,
    tool: use.tool,
    target: use.target,
    input: JSON.stringify(use.input, null, 2),
  });
}

function piArguments(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return { arguments: value };
  }
}

function piText(text: string): string {
  return text
    .replace(/\r\n?|\u2028/g, "\n")
    .replace(/\u2029/g, "\n\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

function readPiRecord(record: StreamRecord, reader: StreamReader): void {
  if (record.type === "tool_execution_end") {
    if (typeof record.toolCallId === "string") {
      reader.outputs.set(
        record.toolCallId,
        toolResultText(recordOf(record.result)?.content),
      );
    }
    return;
  }
  if (record.type !== "message_end") return;
  const message = recordOf(record.message);
  if (message?.role !== "assistant") return;
  noteRecordTime(record, reader);
  const texts: string[] = [];
  for (const block of contentOf(record)) {
    if (block.type === "thinking") {
      noteThinking(reader, block.thinking);
    } else if (block.type === "text" && typeof block.text === "string") {
      const text = piText(block.text);
      if (text.trim() !== "") {
        pushSaid(reader, record, text);
        texts.push(text);
      }
    } else if (block.type === "toolCall" && typeof block.name === "string") {
      const input = piArguments(block.arguments);
      reader.parts.push({
        kind: "used",
        callId: typeof block.id === "string" ? block.id : null,
        tool: block.name,
        target: toolTarget(input),
        input: JSON.stringify(input ?? {}, null, 2),
      });
    }
  }
  if (texts.length > 0) {
    reader.answer = texts.join("\n");
    reader.answerFailed = message.stopReason === "error";
  }
}

const CLAUDE_RECORDS = new Set(["system", "assistant", "user", "result"]);

function readerFor(
  type: unknown,
): ((record: StreamRecord, reader: StreamReader) => void) | null {
  if (typeof type !== "string") return null;
  if (CLAUDE_RECORDS.has(type)) return readClaudeRecord;
  if (type.includes(".")) return readCodexRecord;
  return readPiRecord;
}

function promoteAnswer(reader: StreamReader): void {
  if (reader.answer === null) return;
  if (reader.parts.some((part) => part.kind === "result")) return;
  const at = lastAnswerAt(reader.parts, reader.answer);
  const previous = reader.parts[at];
  if (at < 0 || previous?.kind !== "said") return;
  reader.parts[at] = {
    kind: "result",
    text: reader.answer,
    failed: reader.answerFailed,
    reasoning: previous.reasoning,
  };
}

export function readAgentStream(stdout: string): AgentStreamReading {
  const reader: StreamReader = {
    parts: [],
    outputs: new Map(),
    durationMs: null,
    answer: null,
    answerFailed: false,
    thoughts: [],
    turnStartedAt: null,
  };
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    const record = parsedLine(line);
    const read = record === null ? null : readerFor(record.type);
    if (record === null || read === null) {
      if (reader.parts.at(-1)?.kind !== "unreadable") {
        reader.parts.push({ kind: "unreadable" });
      }
      continue;
    }
    read(record, reader);
  }
  flushReasoning(reader);
  promoteAnswer(reader);
  return {
    parts: reader.parts,
    outputs: reader.outputs,
    durationMs: reader.durationMs,
  };
}

const JOINED_CHANNELS = new Set(["stdout", "stderr"]);

function joinedStreams(
  parts: readonly Readonly<{ channel: string; text: string }>[],
): Readonly<{ channel: string; text: string }>[] {
  const joined: { channel: string; text: string }[] = [];
  for (const part of parts) {
    const previous = joined.at(-1);
    if (
      JOINED_CHANNELS.has(part.channel) && previous?.channel === part.channel
    ) {
      previous.text += part.text;
    } else {
      joined.push({ channel: part.channel, text: part.text });
    }
  }
  return joined;
}

function stepsOfPart(
  part: Readonly<{ channel: string; text: string }>,
  id: string,
  occurredAt: string,
): SessionStep[] {
  if (part.channel === "stderr") {
    if (part.text.trim() === "") return [];
    return [{
      kind: "output",
      id,
      text: part.text,
      lines: part.text.split("\n").length,
      errors: true,
      occurredAt,
    }];
  }
  if (part.channel !== "stdout") {
    return part.text.trim() === ""
      ? []
      : [{ kind: "said", id, text: part.text, occurredAt }];
  }
  const reading = readAgentStream(part.text);
  return reading.parts.map((read, at): SessionStep => {
    const key = `${id}-${at}`;
    switch (read.kind) {
      case "said":
        return {
          kind: "said",
          id: key,
          text: read.text,
          reasoning: read.reasoning,
          occurredAt,
        };
      case "reasoning":
        return {
          kind: "reasoning",
          id: key,
          reasoning: read.reasoning,
          occurredAt,
        };
      case "result":
        return {
          kind: "result",
          id: key,
          text: read.text,
          failed: read.failed,
          reasoning: read.reasoning,
          occurredAt,
        };
      case "unreadable":
        return { kind: "unreadable", id: key, occurredAt };
      case "used": {
        const output = read.callId === null
          ? undefined
          : reading.outputs.get(read.callId);
        return {
          kind: "used",
          id: key,
          tool: read.tool,
          target: read.target,
          detail: output === undefined || output === ""
            ? read.input
            : `${read.input}\n\n${output}`,
          occurredAt,
        };
      }
    }
  });
}

export function archivedOutputSteps(
  reads: readonly ArchivedOutputRead[],
): SessionStep[] {
  return reads.flatMap((read) => {
    if (!read.stream.closed) return [];
    const occurredAt = read.stream.archivedAt ?? read.stream.createdAt;
    return joinedStreams(
      read.batches.flatMap((batch) =>
        batch.parts.filter((part) => part.channel !== "status")
      ),
    ).flatMap((part, at) =>
      stepsOfPart(part, `archived-${read.stream.streamId}-${at}`, occurredAt)
    );
  });
}

export function archivedDuration(
  reads: readonly ArchivedOutputRead[],
): number | null {
  let total: number | null = null;
  for (const read of reads) {
    if (!read.stream.closed) continue;
    const stdout = read.batches.flatMap((batch) =>
      batch.parts.filter((part) => part.channel === "stdout")
    ).map((part) => part.text).join("");
    const reported = readAgentStream(stdout).durationMs;
    const span = read.stream.archivedAt === null
      ? null
      : Date.parse(read.stream.archivedAt) - Date.parse(read.stream.createdAt);
    const duration = reported ?? (span !== null && span >= 0 ? span : null);
    if (duration !== null) total = (total ?? 0) + duration;
  }
  return total;
}

export type ArchiveCounts = Readonly<{ messages: number; tools: number }>;

export function archiveCounts(steps: readonly SessionStep[]): ArchiveCounts {
  return {
    messages:
      steps.filter((step) => step.kind === "said" || step.kind === "result")
        .length,
    tools: steps.filter((step) => step.kind === "used").length,
  };
}

export function withArchivedOutput(
  model: SessionThreadModel,
  steps: readonly SessionStep[],
): SessionThreadModel {
  if (model.turns.length > 0 || steps.length === 0) return model;
  return {
    ...model,
    turns: [{
      message: null,
      receipt: false,
      steps,
      usage: null,
      counts: { steps: steps.length, files: 0, failed: 0 },
    }],
  };
}

/** Folder and file name of a path, so the folder can truncate and the name never. */
export function splitPath(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { folder: "", name: path }
    : { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/** Counts shown in the fine print that ends a turn's work. */
export function formatUsage(
  locale: string | undefined,
  usage: SessionUsage,
): { inputTokens: string; outputTokens: string; cost: string } {
  const tokens = new Intl.NumberFormat(locale);
  const cost = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  return {
    inputTokens: tokens.format(usage.inputTokens),
    outputTokens: tokens.format(usage.outputTokens),
    cost: cost.format(usage.costUsd),
  };
}

/** The most step lines one turn draws before "Show N more". */
export const MAX_STEP_LINES = 30;

/** Whether a turn's work starts open: the live turn while running, or a failure. */
export function opensByDefault(
  turn: SessionTurn,
  isNewest: boolean,
  running: boolean,
  archived = false,
): boolean {
  if (archived) return false;
  return (isNewest && running) || turn.counts.failed > 0 ||
    turn.steps.some((step) => step.kind === "output" && step.errors);
}

/**
 * A quiet relative time, in the locale's own short form: "15m", "2h", "3d".
 * The exact instant travels beside it as the element's datetime and title, so a
 * shortened label never hides when something happened.
 */
export function relativeTime(
  iso: string,
  locale: string | undefined,
  now: Date,
): { exact: string; label: string } {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return { exact: iso, label: iso };
  const minutes = Math.round((now.getTime() - then) / 60_000);
  const format = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "narrow",
  });
  const label = Math.abs(minutes) < 60
    ? format.format(-minutes, "minute")
    : Math.abs(minutes) < 60 * 24
    ? format.format(-Math.round(minutes / 60), "hour")
    : format.format(-Math.round(minutes / (60 * 24)), "day");
  return { exact: iso, label };
}

/** What the line above the composer says about a session, from its status and thread. */
export type SessionNowSummary =
  | Readonly<{ kind: "working"; toolName?: string; since?: string }>
  | Readonly<{ kind: "waiting" }>
  | Readonly<{ kind: "failed"; reason?: string }>
  | Readonly<{ kind: "idle" }>;

/**
 * The status decides the line, and the thread adds detail to it: a session that
 * is starting is waiting to start; an active one is working, naming the tool
 * that is still running when there is one; a failed one says why when the feed
 * does. Finished, interrupted and any status the client does not know say
 * nothing, because guessing would tell the reader something untrue.
 */
export function summarizeNow(
  status: string,
  model: SessionThreadModel,
): SessionNowSummary {
  switch (status) {
    case "starting":
      return { kind: "waiting" };
    case "active": {
      const steps = model.turns.flatMap((turn) => turn.steps);
      const running = [...steps].reverse().find((step) =>
        step.kind === "tool" && step.phase === "started"
      );
      return running && running.kind === "tool"
        ? { kind: "working", toolName: running.name, since: running.occurredAt }
        : { kind: "working" };
    }
    case "failed":
      return model.end?.reason
        ? { kind: "failed", reason: model.end.reason }
        : { kind: "failed" };
    default:
      return { kind: "idle" };
  }
}

/** Statuses of a session that is still doing something. */
export const LIVE_SESSION_STATUSES: ReadonlySet<string> = new Set([
  "starting",
  "active",
  "waiting",
]);

export type EmptyThreadCopy = Readonly<{
  title:
    | "session.thread.empty.finished"
    | "session.thread.empty.failed"
    | "session.thread.empty.stopped"
    | "session.thread.empty.title";
  body?: "session.thread.empty.body";
}>;

export function emptyThreadCopy(sessionStatus?: string): EmptyThreadCopy {
  if (sessionStatus === undefined || LIVE_SESSION_STATUSES.has(sessionStatus)) {
    return {
      title: "session.thread.empty.title",
      body: "session.thread.empty.body",
    };
  }
  if (sessionStatus === "finished") {
    return { title: "session.thread.empty.finished" };
  }
  return sessionStatus === "failed"
    ? { title: "session.thread.empty.failed" }
    : { title: "session.thread.empty.stopped" };
}

/** The session a step's thread shows: the newest one still running, else the newest. */
export function pickSession<
  Session extends { status: string; createdAt: string },
>(sessions: readonly Session[]): Session | null {
  const newest = (list: readonly Session[]) =>
    [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  return newest(
    sessions.filter((session) => LIVE_SESSION_STATUSES.has(session.status)),
  ) ??
    newest(sessions);
}

/**
 * The newest events of one session, in sequence order and bounded. Events
 * arrive in order, so each is appended; only a late one is sorted into place,
 * and a repeat of a sequence replaces it instead of showing twice. Past `max`
 * the oldest fall off and the window says it is no longer the whole session.
 */
export function createFeedWindow(max: number) {
  const ordered: SessionFeedItem[] = [];
  const seen = new Set<string>();
  let newest: bigint | null = null;
  let unsorted = false;
  let truncated = false;
  /** The newest sequence that fell off the front: nothing at or below it comes back. */
  let dropped: bigint | null = null;
  const bySequence = (a: SessionFeedItem, b: SessionFeedItem) => {
    const left = BigInt(a.sequence);
    const right = BigInt(b.sequence);
    return left < right ? -1 : left > right ? 1 : a.id.localeCompare(b.id);
  };
  return {
    take(item: SessionFeedItem): void {
      if (seen.has(item.sequence)) {
        // The repeat is nearly always among the newest, so look from the end.
        for (let at = ordered.length - 1; at >= 0; at -= 1) {
          if (ordered[at].sequence === item.sequence) {
            ordered[at] = item;
            break;
          }
        }
        return;
      }
      const key = BigInt(item.sequence);
      // A replay of an event the window already let go would displace a newer one.
      if (dropped !== null && key <= dropped) return;
      seen.add(item.sequence);
      ordered.push(item);
      if (newest === null || key > newest) newest = key;
      else unsorted = true;
      if (ordered.length > max) {
        for (const gone of ordered.splice(0, ordered.length - max)) {
          seen.delete(gone.sequence);
          const goneKey = BigInt(gone.sequence);
          if (dropped === null || goneKey > dropped) dropped = goneKey;
        }
        truncated = true;
      }
    },
    /** The window as a new array, so a caller can hand it to React. */
    items(): SessionFeedItem[] {
      if (unsorted) {
        ordered.sort(bySequence);
        unsorted = false;
      }
      return ordered.slice();
    },
    /** The newest sequence seen, where a stream resumes from. */
    newest(): string | undefined {
      return newest === null ? undefined : newest.toString();
    },
    truncated(): boolean {
      return truncated;
    },
    /** Marks the window as partial when history itself was cut short. */
    markTruncated(): void {
      truncated = true;
    },
  };
}

/** How long to wait before the next stream attempt: 1 s, doubling, at most 15 s. */
export function backoffDelay(retries: number): number {
  return Math.min(1_000 * 2 ** retries, 15_000);
}
