import type { ReactNode } from "react";

export type StepPickerItem = Readonly<{
  id: string;
  title: string;
  line?: string | undefined;
  icon?: ReactNode;
  group: string;
}>;

export type StepPickerGroup = Readonly<{ id: string; label: string }>;

type Section = Readonly<{
  id: string;
  label: string;
  items: readonly StepPickerItem[];
}>;

export function pickerSections(
  items: readonly StepPickerItem[],
  groups: readonly StepPickerGroup[],
  suggested: readonly string[],
  query: string,
  chip: string | null,
  suggestedLabel: string,
): readonly Section[] {
  const needle = query.trim().toLowerCase();
  const matches = items.filter((item) =>
    (chip === null || item.group === chip) &&
    (needle === "" ||
      item.title.toLowerCase().includes(needle) ||
      (item.line ?? "").toLowerCase().includes(needle))
  );
  const leading = needle === "" && chip === null
    ? suggested.flatMap((id) => matches.filter((item) => item.id === id))
    : [];
  const led = new Set(leading.map((item) => item.id));
  const rest = groups.map((group) => ({
    id: group.id,
    label: group.label,
    items: matches.filter((item) =>
      item.group === group.id && !led.has(item.id)
    ),
  }));
  return [
    ...(leading.length === 0
      ? []
      : [{ id: "suggested", label: suggestedLabel, items: leading }]),
    ...rest,
  ].filter((section) => section.items.length > 0);
}
