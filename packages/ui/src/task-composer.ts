import type { ClientOutputMap } from "@bakery/contracts/client";
import type { ReactNode } from "react";
import {
  isTaskComposerTaskType,
  TASK_COMPOSER_TASK_TYPES,
  type TaskComposerTaskType,
} from "./atoms/task-composer-task-types.ts";
import {
  type PromptChip,
  type PromptChipCardLabels,
  type PromptChipDetail,
  type PromptChipState,
  PromptEditor,
  type PromptMenu,
  type PromptMenuGroup,
  type PromptMenuItem,
  type PromptNotice,
  type PromptSegment,
  type PromptTrigger,
  type TaskComposerPrompt,
} from "./prompt-editor.tsx";

export type TaskComposerSetupReason = NonNullable<
  ClientOutputMap["Page<WorkflowPreset>"]["items"][number]["availability"]
>["reasons"][number];

export { isTaskComposerTaskType, PromptEditor, TASK_COMPOSER_TASK_TYPES };
export type { TaskComposerTaskType };

export type TaskComposerOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type TaskComposerWorkflow = TaskComposerOption;

export type TaskComposerChoice = {
  label: string;
  options: readonly TaskComposerOption[];
  value: string;
  onChange: (value: string) => void;
  onOpen?: () => void;
};

export type TaskComposerValues = {
  repositoryId: string;
  presetId: string;
  taskType: string;
  description: string;
  budget: string;
};

export type TaskComposerField = keyof TaskComposerValues;

export type TaskComposerSubmitState =
  | "idle"
  | "submitting"
  | "unknown"
  | "conflict"
  | "forbidden"
  | "error";

export type TaskComposerView =
  | "ready"
  | "loading"
  | "empty"
  | "offline"
  | "reconnecting";

export type TaskComposerLabels = Readonly<{
  form: string;
  heading: ReactNode;
  intro: ReactNode;
  placeholder: string;
  description: string;
  brief: string;
  repository: string;
  repositoryPlaceholder: string;
  branch: string;
  dropFiles: ReactNode;
  dropMoreFiles: ReactNode;
  browse: ReactNode;
  dropHint: ReactNode;
  dropActive: ReactNode;
  attachedList: string;
  more: ReactNode;
  moreSummary: ReactNode;
  workflow: string;
  workflowHelp: ReactNode;
  budget: ReactNode;
  budgetHint: ReactNode;
  submit: ReactNode;
  submitting: ReactNode;
  retry: ReactNode;
  discard: ReactNode;
  loading: ReactNode;
  empty: ReactNode;
  offline: ReactNode;
  reconnecting: ReactNode;
  unknown: ReactNode;
  conflict: ReactNode;
  forbidden: ReactNode;
  error: ReactNode;
  setupHeading: ReactNode;
  setupNoWorkflow: ReactNode;
  setupUnknown: ReactNode;
  setupRequired: Readonly<Record<TaskComposerSetupReason, ReactNode>>;
}>;

export type TaskComposerPlanFirst = Readonly<{
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>;

export type TaskComposerApproval = Readonly<{
  label: ReactNode;
  hint: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>;

export type TaskComposerFile = Readonly<{
  key: string;
  name: string;
  detail: ReactNode;
  preview?: string;
  status?: ReactNode;
  problem?: ReactNode;
  progress?: ReactNode;
  removeLabel: string;
  onRemove?: () => void;
  retryLabel?: string;
  onRetry?: () => void;
}>;

export type TaskComposerSourceChoice = "describe" | "issue";

export type TaskComposerSource = Readonly<{
  label: string;
  describe: string;
  issue: string;
  value: TaskComposerSourceChoice;
  onChange: (value: TaskComposerSourceChoice) => void;
}>;

export type TaskComposerIssue = Readonly<{
  key: string;
  reference: string;
  title: string;
  detail: ReactNode;
  useLabel: string;
  onUse: () => void;
}>;

export type TaskComposerIssues = Readonly<{
  searchLabel: string;
  clearSearchLabel: string;
  searchPlaceholder: string;
  query: string;
  onQuery: (query: string) => void;
  listLabel: string;
  items: readonly TaskComposerIssue[];
  state: "ready" | "loading" | "empty" | "error";
  message?: ReactNode;
  more?: Readonly<{ label: string; onMore: () => void; busy?: boolean }>;
  footer: ReactNode;
}>;

export type TaskComposerLinkedIssue = Readonly<{
  label: ReactNode;
  reference: string;
  title: string;
  removeLabel: string;
  onRemove?: () => void;
}>;

export type TaskComposerFiles = Readonly<{
  items: readonly TaskComposerFile[];
  dragging?: boolean;
  full?: boolean;
  note?: ReactNode;
  problem?: ReactNode;
  onAdd?: (files: readonly File[]) => void;
  onBrowse?: () => void;
}>;

export type {
  PromptChip,
  PromptChipCardLabels,
  PromptChipDetail,
  PromptChipState,
  PromptNotice,
  PromptSegment,
  PromptMenu,
  PromptMenuGroup,
  PromptMenuItem,
  PromptTrigger,
  TaskComposerPrompt,
};
