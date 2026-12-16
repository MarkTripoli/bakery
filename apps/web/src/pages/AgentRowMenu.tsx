import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label={say("menu.label", { agent: name })}
          size="sm"
          variant="ghost"
        >
          {say("menu.more")}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={say("menu.label", { agent: name })}
        className="w-auto p-1"
      >
        <nav aria-label={say("menu.label", { agent: name })}>
          <Button
            aria-pressed={autoUpdate}
            disabled={settings.busy}
            variant="ghost"
            className="w-full justify-start"
            onClick={() => {
              setOpen(false);
              settings.choose(row);
            }}
          >
            {say("menu.autoUpdate")}
          </Button>
        </nav>
      </PopoverContent>
    </Popover>
  );
}
