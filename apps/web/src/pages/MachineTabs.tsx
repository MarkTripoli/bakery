import type { ReactNode } from "react";
import { Combobox } from "@/components/ui/combobox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
      <Tabs onValueChange={onSelect} value={selectedId}>
        <TabsList aria-label={ariaLabel} variant="line">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id}>
              {tab.label}
              {tab.badge}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((tab) => (
          <TabsContent
            className="flex min-w-0 flex-col gap-4"
            key={tab.id}
            value={tab.id}
          >
            {tab.content}
          </TabsContent>
        ))}
      </Tabs>
    );
  }
  const selected = tabs.find((tab) => tab.id === selectedId) ?? tabs[0];
  return (
    <div className="flex flex-col gap-4">
      <Combobox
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
      <div
        className="flex flex-col gap-4"
        role="region"
        aria-label={selected?.label}
      >
        {selected?.content}
      </div>
    </div>
  );
}
