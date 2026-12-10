import type { ReactNode } from "react";
import * as UI from "@bakery/ui";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";

export type MachineTab = {
  readonly badge?: ReactNode | undefined;
  readonly content: ReactNode;
  readonly id: string;
  readonly label: string;
  readonly note?: string | undefined;
};

export function MachineTabs(
  { "aria-label": ariaLabel, onSelect, selectedId, tabs }: {
    readonly "aria-label": string;
    readonly onSelect: (id: string) => void;
    readonly selectedId: string;
    readonly tabs: readonly MachineTab[];
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  if (!phone) {
    return (
      <UI.Tabs
        aria-label={ariaLabel}
        onSelect={onSelect}
        selectedId={selectedId}
        tabs={tabs}
        variant="route"
      />
    );
  }
  const selected = tabs.find((tab) => tab.id === selectedId) ?? tabs[0];
  return (
    <UI.Stack gap="standard">
      <UI.Combobox
        appearance="filter"
        label={ariaLabel}
        name="machine-section"
        onChange={(event) => onSelect(event.target.value)}
        options={tabs.map((tab) => ({
          label: translate("machines.tabs.show", {
            tab: tab.note === undefined
              ? tab.label
              : `${tab.label}, ${tab.note}`,
          }),
          value: tab.id,
        }))}
        value={selected?.id ?? ""}
      />
      <UI.Stack gap="standard" role="region" aria-label={selected?.label}>
        {selected?.content}
      </UI.Stack>
    </UI.Stack>
  );
}
