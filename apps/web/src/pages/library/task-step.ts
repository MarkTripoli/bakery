import {
  FREEFORM_READ_ONLY_TOOLS,
  FREEFORM_RENDER_TOOL,
  FREEFORM_WEB_TOOLS,
  FREEFORM_WRITE_TOOLS,
  freeformToolsWriteFiles,
} from "@bakery/contracts/freeform-tools";
import type { MessageKey } from "@bakery/i18n";

export const TASK_ACTION = "agent.freeform";
export const TASK_PROMPT_MAX = 8000;
export const TASK_READ_TOOLS: readonly string[] = FREEFORM_READ_ONLY_TOOLS;
export const TASK_WEB_TOOLS: readonly string[] = FREEFORM_WEB_TOOLS;
export const TASK_FILE_TOOLS: readonly string[] = [
  ...FREEFORM_WRITE_TOOLS,
  FREEFORM_RENDER_TOOL,
];
export const TASK_TOOLS: readonly string[] = [
  ...TASK_READ_TOOLS,
  ...TASK_WEB_TOOLS,
  ...TASK_FILE_TOOLS,
];
export const TASK_DEFAULT_TOOLS: readonly string[] = TASK_READ_TOOLS;

export const TASK_TOOL_NAMES: Readonly<Record<string, MessageKey>> = {
  Read: "library.editor.task.tool.read",
  Glob: "library.editor.task.tool.glob",
  Grep: "library.editor.task.tool.grep",
  WebSearch: "library.editor.task.tool.webSearch",
  WebFetch: "library.editor.task.tool.webFetch",
  Write: "library.editor.task.tool.write",
  Edit: "library.editor.task.tool.edit",
  RenderMock: "library.editor.task.tool.renderMock",
};

export const TASK_HARNESSES = ["claude", "codex", "pi"] as const;
export type TaskHarness = typeof TASK_HARNESSES[number];
export const TASK_HARNESS_TOOLS: Readonly<
  Record<TaskHarness, readonly string[]>
> = {
  claude: TASK_TOOLS,
  codex: TASK_READ_TOOLS,
  pi: TASK_READ_TOOLS,
};

export function harnessesWithout(tool: string): readonly TaskHarness[] {
  return TASK_HARNESSES.filter((harness) =>
    !TASK_HARNESS_TOOLS[harness].includes(tool)
  );
}

export const CLAUDE_HARNESS = "claude_code";

const AGENT_HARNESSES: ReadonlyMap<string, TaskHarness> = new Map<
  string,
  TaskHarness
>([
  [CLAUDE_HARNESS, "claude"],
  ["codex", "codex"],
  ["pi", "pi"],
]);

export function taskToolsFor(harness: string | null): readonly string[] {
  const known = harness === null ? undefined : AGENT_HARNESSES.get(harness);
  return known === undefined ? TASK_DEFAULT_TOOLS : TASK_HARNESS_TOOLS[known];
}

export function taskToolsRefused(
  tools: readonly string[] | null,
  harness: string | null,
): readonly string[] {
  if (tools === null || harness === null) return [];
  const offered = taskToolsFor(harness);
  return tools.filter((tool) =>
    TASK_FILE_TOOLS.includes(tool) && !offered.includes(tool)
  );
}

export function taskToolsShown(
  tools: readonly string[] | null,
  harness: string | null,
): readonly string[] {
  const offered = taskToolsFor(harness);
  const chosen = tools ?? [];
  return TASK_TOOLS.filter((tool) =>
    !TASK_FILE_TOOLS.includes(tool) || offered.includes(tool) ||
    chosen.includes(tool)
  );
}

export function taskWritesFiles(tools: readonly string[]): boolean {
  return freeformToolsWriteFiles(tools);
}
export const TASK_MINUTES: readonly number[] = [5, 15, 30, 60, 120];
export const TASK_TURNS_MAX = 50;
export const TASK_COST_MAX = 100;

export type TaskFields = Readonly<{
  prompt: string;
  turns: string;
  minutes: number | null;
  cost: string;
  tools: readonly string[] | null;
}>;

export const NEW_TASK = {
  prompt: "",
  turns: "20",
  minutes: 30,
  cost: "5",
  tools: TASK_DEFAULT_TOOLS,
} satisfies TaskFields;

const INPUT_KEYS: ReadonlySet<string> = new Set([
  "prompt",
  "maxTurns",
  "timeout",
  "maxCostUsd",
  "allowedTools",
]);
const DURATION = /^(?:PT(?:(\d+)H)?(?:(\d+)M)?|(\d+)(m|h))$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function textOf(value: unknown): string | null {
  if (value === undefined) return "";
  if (typeof value === "string") return value.startsWith("$") ? null : value;
  return isPlainObject(value) && Object.keys(value).join() === "$literal" &&
      typeof value.$literal === "string"
    ? value.$literal
    : null;
}

function minutesOf(value: unknown): number | null {
  const found = typeof value === "string" ? DURATION.exec(value) : null;
  if (found === null) return null;
  const [, hours, minutes, short, unit] = found;
  const total = short === undefined
    ? Number(hours ?? 0) * 60 + Number(minutes ?? 0)
    : Number(short) * (unit === "h" ? 60 : 1);
  return total > 0 ? total : null;
}

const timeoutOf = (minutes: number): string =>
  minutes % 60 === 0 ? `PT${minutes / 60}H` : `PT${minutes}M`;

const isToolList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((tool) => TASK_TOOLS.includes(tool));

export function taskOfNode(
  node: Readonly<Record<string, unknown>> | undefined,
): TaskFields | null {
  const input = node?.with ?? {};
  if (
    !isPlainObject(input) ||
    Object.keys(input).some((key) => !INPUT_KEYS.has(key))
  ) {
    return null;
  }
  const prompt = textOf(input.prompt);
  const minutes = input.timeout === undefined ? null : minutesOf(input.timeout);
  const turns = input.maxTurns ?? "";
  const cost = input.maxCostUsd ?? "";
  const tools = input.allowedTools === undefined ? null : input.allowedTools;
  if (
    prompt === null || (input.timeout !== undefined && minutes === null) ||
    (turns !== "" && typeof turns !== "number") ||
    (cost !== "" && typeof cost !== "number") ||
    !(tools === null || isToolList(tools))
  ) {
    return null;
  }
  return {
    prompt,
    minutes,
    turns: String(turns),
    cost: String(cost),
    tools,
  };
}

export function turnsOf(text: string): number | null {
  const turns = /^\d+$/.test(text.trim()) ? Number(text) : 0;
  return turns >= 1 && turns <= TASK_TURNS_MAX ? turns : null;
}

export function costOf(text: string): number | null {
  const cost = text.trim() === "" ? -1 : Number(text);
  return cost >= 0 && cost <= TASK_COST_MAX ? cost : null;
}

export function taskInput(fields: TaskFields): Record<string, unknown> {
  return {
    ...(fields.prompt === "" ? {} : {
      prompt: fields.prompt.includes("$")
        ? { $literal: fields.prompt }
        : fields.prompt,
    }),
    ...(fields.turns === "" ? {} : { maxTurns: Number(fields.turns) }),
    ...(fields.minutes === null ? {} : { timeout: timeoutOf(fields.minutes) }),
    ...(fields.cost === "" ? {} : { maxCostUsd: Number(fields.cost) }),
    ...(fields.tools === null ? {} : { allowedTools: [...fields.tools] }),
  };
}

export const typedTurns = (text: string): boolean => /^\d{0,4}$/.test(text);

export const typedCost = (text: string): boolean =>
  /^(\d{1,4}(\.\d*)?)?$/.test(text);

export function sameTask(left: TaskFields, right: TaskFields): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export type TaskProblem = Readonly<
  {
    field: "prompt" | "minutes" | "turns" | "cost" | "tools";
    refused?: readonly string[];
  }
>;

export const isTaskField = (field: string): field is TaskProblem["field"] =>
  ["prompt", "minutes", "turns", "cost", "tools"].includes(field);

export function taskProblems(
  fields: TaskFields,
  harness: string | null = null,
): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  const refused = taskToolsRefused(fields.tools, harness);
  if (fields.prompt.trim() === "") problems.push({ field: "prompt" });
  if (fields.minutes === null) problems.push({ field: "minutes" });
  if (costOf(fields.cost) === null) problems.push({ field: "cost" });
  if (turnsOf(fields.turns) === null) problems.push({ field: "turns" });
  if (fields.tools === null) problems.push({ field: "tools" });
  if (refused.length > 0) problems.push({ field: "tools", refused });
  return problems;
}
