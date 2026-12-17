import type { MessageKey } from "@bakery/i18n";
import { LoadingButton } from "@/components/loading-button";
import { ConfirmDialog } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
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
    <ConfirmDialog
      open={row !== null}
      onOpenChange={(open) => {
        if (!open) settings.dismiss();
      }}
      busy={settings.busy}
      title={say("dialog.autoUpdate.title", { agent })}
      cancelAction={
        <Button variant="outline" onClick={settings.dismiss}>
          {say("dialog.cancel")}
        </Button>
      }
      confirmAction={
        <LoadingButton
          loading={settings.busy}
          onClick={() => void settings.confirm()}
        >
          {say("dialog.autoUpdate.confirm")}
        </LoadingButton>
      }
    >
      <div className="flex flex-col gap-2">
        <p>{say("dialog.autoUpdate.body", { agent, machine })}</p>
        {row?.detected?.external
          ? <p>{say("dialog.autoUpdate.external", { agent })}</p>
          : null}
      </div>
    </ConfirmDialog>
  );
}
