import type { IconGlyphName } from "@bakery/ui";

export const TASK_TOOLS = [
  "chat",
  "preview",
  "simulator",
  "changes",
  "artifacts",
  "run",
] as const;

export type TaskTool = (typeof TASK_TOOLS)[number];

export const TASK_TOOL_GLYPH: Readonly<Record<TaskTool, IconGlyphName>> = {
  chat: "chat",
  preview: "monitor",
  simulator: "phone",
  changes: "code",
  artifacts: "file",
  run: "terminal",
};
