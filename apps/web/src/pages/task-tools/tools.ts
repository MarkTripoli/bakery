import {
  FileDiffIcon,
  FileTextIcon,
  LinkIcon,
  ListChecksIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageSquareIcon,
  MonitorIcon,
  SmartphoneIcon,
  SquareTerminalIcon,
} from "lucide-react";

export const TASK_WORK_TOOLS = [
  "run",
  "plan",
  "changes",
  "checks",
  "artifacts",
  "related",
] as const;

export const TASK_SIDE_TOOLS = ["preview", "simulator", "chat"] as const;

export const TASK_TOOLS = [...TASK_WORK_TOOLS, ...TASK_SIDE_TOOLS] as const;

export type TaskTool = (typeof TASK_TOOLS)[number];

export const TASK_TOOL_ICON: Readonly<Record<TaskTool, LucideIcon>> = {
  run: SquareTerminalIcon,
  plan: ListTodoIcon,
  changes: FileDiffIcon,
  checks: ListChecksIcon,
  artifacts: FileTextIcon,
  related: LinkIcon,
  preview: MonitorIcon,
  simulator: SmartphoneIcon,
  chat: MessageSquareIcon,
};
