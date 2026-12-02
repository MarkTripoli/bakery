import { useState } from "react";
import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { AgentSettings } from "./machine-agent-settings.ts";
import type { AgentRow } from "./machine-agents.ts";

export function AgentRowMenu(
  { row, name, settings }: Readonly<{
    row: AgentRow;
    name: string;
    settings: AgentSettings;
  }>,
) {
  const { translate } = useI18n();
  const say = (key: string, values?: Record<string, string>) =>
    translate(`machines.agents.${key}` as MessageKey, values);
  const [open, setOpen] = useState(false);
  const autoUpdate = settings.autoUpdateOf(row);
  if (autoUpdate === null) return null;
  return (
    <UI.Popover
      label={say("menu.label", { agent: name })}
      variant="interactive"
      align="end"
      open={open}
      onOpenChange={setOpen}
      triggerAppearance="toolbar"
      trigger={
        <>
          {say("menu.more")}
          <UI.VisuallyHidden>{name}</UI.VisuallyHidden>
        </>
      }
    >
      <UI.Menu
        aria-label={say("menu.label", { agent: name })}
        variant="selection"
        items={[{
          id: "autoUpdate",
          label: say("menu.autoUpdate"),
          selected: autoUpdate,
          disabled: settings.busy,
        }]}
        onSelect={() => {
          setOpen(false);
          settings.choose(row);
        }}
      />
    </UI.Popover>
  );
}
