import { useState } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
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
    <UI.Stack data-testid="provider-row-jira" gap="compact">
      <UI.ObjectRow
        actions={canManage
          ? (
            <UI.Button
              aria-label={translate("integrations.jira.connect")}
              onClick={() => setOpen(true)}
              type="button"
              variant="secondary"
            >
              {translate("settings.connections.home.connect")}
            </UI.Button>
          )
          : undefined}
        aligned
        identity={
          <UI.Inline gap="compact">
            <UI.Avatar alt={name} fallback={name.slice(0, 1)} size="small" />
            <UI.Text variant="strong">{name}</UI.Text>
          </UI.Inline>
        }
        metadata={translate("integrations.jira.purpose")}
      />
      {open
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
    </UI.Stack>
  );
}
