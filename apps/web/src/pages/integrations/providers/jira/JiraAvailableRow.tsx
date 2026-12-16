import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
import { ConnectionListRow } from "../../ConnectionListRow.tsx";
import { JiraConnectDialog } from "./JiraConnectDialog.tsx";
import { useJiraSave } from "./use-jira-save.ts";

export function JiraAvailableRow(
  { providerId, canManage, onConnected }: {
    readonly providerId: string;
    readonly canManage: boolean;
    readonly onConnected: (message: string) => void;
  },
) {
  const { translate } = useI18n();
  const save = useJiraSave();
  const [open, setOpen] = useState(false);
  const name = translate("integrations.jira.name");
  const close = () => {
    save.reset();
    setOpen(false);
  };
  return (
    <ConnectionListRow
      actions={canManage
        ? (
          <Button
            aria-label={translate("integrations.jira.connect")}
            className="pointer-coarse:h-11"
            onClick={() => setOpen(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            {translate("settings.connections.home.connect")}
          </Button>
        )
        : undefined}
      below={open
        ? (
          <JiraConnectDialog
            checking={save.status === "checking"}
            failure={save.failure}
            mode="connect"
            onClose={close}
            onSubmit={(values) =>
              void save.connect(providerId, values).then((saved) => {
                if (saved === null) return;
                setOpen(false);
                onConnected(
                  translate("integrations.jira.connected", {
                    name: saved.connectedAs,
                  }),
                );
              })}
          />
        )
        : null}
      provider="jira"
      providerName={name}
      purpose={translate("integrations.jira.purpose")}
      testId="provider-row-jira"
      title={name}
    />
  );
}
