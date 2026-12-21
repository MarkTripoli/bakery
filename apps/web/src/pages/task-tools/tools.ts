import {
  FileDiffIcon,
  FileTextIcon,
  LinkIcon,
  ListChecksIcon,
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
  "checks",
  "artifacts",
  "related",
  "run",
] as const;

export type TaskTool = (typeof TASK_TOOLS)[number];

export const TASK_TOOL_ICON: Readonly<Record<TaskTool, LucideIcon>> = {
  chat: MessageSquareIcon,
  preview: MonitorIcon,
  simulator: SmartphoneIcon,
  changes: FileDiffIcon,
  checks: ListChecksIcon,
  artifacts: FileTextIcon,
  related: LinkIcon,
  run: SquareTerminalIcon,
};
