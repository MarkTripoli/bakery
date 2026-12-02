import * as UI from "@bakery/ui";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { AgentSettings } from "./machine-agent-settings.ts";

export function AutoUpdateConfirm(
  { settings, machine }: Readonly<{ settings: AgentSettings; machine: string }>,
) {
  const { translate } = useI18n();
  const say = (key: string, values?: Record<string, string>) =>
    translate(`machines.agents.${key}` as MessageKey, values);
  const row = settings.pending;
  const agent = row === null
    ? ""
    : translate(`machines.agent.${row.agent}` as MessageKey);
  return (
    <UI.AlertDialog
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) settings.dismiss();
      }}
      variant="security"
      title={say("dialog.autoUpdate.title", { agent })}
      cancelAction={
        <UI.Button variant="secondary" onClick={settings.dismiss}>
          {say("dialog.cancel")}
        </UI.Button>
      }
      confirmAction={
        <UI.Button
          loading={settings.busy}
          onClick={() => void settings.confirm()}
        >
          {say("dialog.autoUpdate.confirm")}
        </UI.Button>
      }
    >
      <UI.Stack gap="compact">
        <UI.Text>{say("dialog.autoUpdate.body", { agent, machine })}</UI.Text>
        {row?.detected?.external
          ? <UI.Text>{say("dialog.autoUpdate.external", { agent })}</UI.Text>
          : null}
      </UI.Stack>
    </UI.AlertDialog>
  );
}
