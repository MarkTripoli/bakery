import type { ClientOutputMap } from "@bakery/contracts/client";
import type { ReactNode } from "react";

export type ChipGlyph =
  | "alert"
  | "arrow"
  | "back"
  | "building"
  | "check"
  | "computer"
  | "document"
  | "key"
  | "lock"
  | "mail"
  | "person"
  | "phone"
  | "plug"
  | "shield"
  | "chevron-down"
  | "work-list"
  | "applications"
  | "terminal"
  | "monitor"
  | "integration"
  | "lightning"
  | "settings-sun"
  | "search"
  | "list-search"
  | "menu"
  | "phone-status"
  | "listening"
  | "server"
  | "laptop"
  | "book"
  | "plus"
  | "paperclip"
  | "chevron-up"
  | "chevron-right"
  | "file"
  | "clock"
  | "refresh"
  | "upload"
  | "caution"
  | "plan"
  | "chat"
  | "chevron-left"
  | "lanes"
  | "branch"
  | "info"
  | "issue"
  | "close"
  | "bell"
  | "warning"
  | "question"
  | "code"
  | "error"
  | "offline"
  | "film"
  | "folder"
  | "compose"
  | "tasks"
  | "inbox"
  | "folder-open"
  | "library"
  | "gear"
  | "chevrons-up-down"
  | "ellipsis"
  | "image"
  | "sun"
  | "moon"
  | "circle-dot"
  | "circle-dashed"
  | "circle-check"
  | "circle-alert"
  | "repository"
  | "bot"
  | "users"
  | "chart"
  | "scroll"
  | "palette"
  | "server-cog"
  | "half-disc"
  | "home"
  | "recent-apps"
  | "keyboard";

export type PromptChipState =
  | "looking"
  | "resolved"
  | "no_access"
  | "not_found"
  | "unavailable";

export type PromptChipDetail = Readonly<{
  kind: string;
  title?: string;
  facts?: string;
  gets: string;
  href?: string;
  open?: string;
  read?: Readonly<{ text: string; title: string }>;
}>;

export type PromptChip = Readonly<{
  key: string;
  type: string;
  label: string;
  name: string;
  glyph: ChipGlyph;
  mono?: boolean;
  state?: PromptChipState;
  source?: string;
  send?: Readonly<{ type: string; key: string }>;
  detail?: PromptChipDetail;
}>;

export type PromptChipCardLabels = Readonly<{
  gets: string;
  open: string;
  keep: string;
  remove: string;
}>;

export type PromptNotice = Readonly<{
  id: string;
  tone: "info" | "warning";
  text: string;
  action?: Readonly<{ label: string; onAction: () => void }>;
}>;

export type PromptSegment = string | PromptChip;

export type PromptMenuItem = Readonly<{
  id: string;
  label: string;
  description?: string;
  meta?: string;
  status?: string;
  glyph: ChipGlyph;
  mono?: boolean;
  disabled?: boolean;
  mark?: Readonly<{ provider: string; name: string }>;
  chip?: PromptChip;
  onSelect?: () => void;
}>;

export type PromptMenuGroup = Readonly<{
  label: string;
  items: readonly PromptMenuItem[];
}>;

export type PromptMenu = Readonly<{
  heading: string;
  listLabel: string;
  groups: readonly PromptMenuGroup[];
  empty: string;
  busy?: boolean;
  footer?: ReactNode;
  keys?: ReactNode;
}>;

export type PromptTrigger = "/" | "@";

export type PromptPasteLimit = Readonly<{
  max: number;
  onCut: (pastedLength: number) => void;
}>;

export type TaskComposerPrompt = Readonly<{
  chips: readonly PromptChip[];
  menu: (trigger: PromptTrigger, query: string) => PromptMenu | null;
  triggers: readonly PromptTrigger[];
  onQuery?: (trigger: PromptTrigger | null, query: string) => void;
  paste?: (text: string) => readonly PromptSegment[] | null;
  pasteLimit?: PromptPasteLimit;
  card?: PromptChipCardLabels;
  fixed?: boolean;
  notices?: readonly PromptNotice[];
  hint?: ReactNode;
  onChange: (description: string, chips: readonly PromptChip[]) => void;
}>;

export type TaskComposerSetupReason = NonNullable<
  ClientOutputMap["Page<WorkflowPreset>"]["items"][number]["availability"]
>["reasons"][number];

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
  | "notStarted"
  | "conflict"
  | "forbidden"
  | "error";

export type TaskComposerNotStarted = Readonly<{
  reason: ReactNode;
  retryLabel: ReactNode;
  openLabel: ReactNode;
  onOpen: () => void;
}>;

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
