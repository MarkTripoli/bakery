import type { ReactNode } from "react";
import type { IconGlyphName } from "./atoms/IconGlyph.tsx";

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
  glyph: IconGlyphName;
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
  glyph: IconGlyphName;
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
