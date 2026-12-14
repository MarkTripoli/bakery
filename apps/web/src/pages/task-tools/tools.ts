import {
  FileDiffIcon,
  FileTextIcon,
  type LucideIcon,
  MessageSquareIcon,
  MonitorIcon,
  SmartphoneIcon,
  SquareTerminalIcon,
} from "lucide-react";

export const TASK_TOOLS = [
  "chat",
  "preview",
  "simulator",
  "changes",
  "artifacts",
  "run",
] as const;

export type TaskTool = (typeof TASK_TOOLS)[number];

export const TASK_TOOL_ICON: Readonly<Record<TaskTool, LucideIcon>> = {
  chat: MessageSquareIcon,
  preview: MonitorIcon,
  simulator: SmartphoneIcon,
  changes: FileDiffIcon,
  artifacts: FileTextIcon,
  run: SquareTerminalIcon,
};
