import { useState } from "react";
import * as UI from "@bakery/ui";
import type { IntegrationConnection } from "../../../../api/client.ts";
import { useI18n } from "../../../../i18n/I18nProvider.tsx";
import { JiraConnectDialog } from "./JiraConnectDialog.tsx";
import { jiraDetailsOf } from "./model.ts";
import { useJiraSave } from "./use-jira-save.ts";

export function JiraReplaceTokenButton(
  { connection, variant, onReplaced }: {
    readonly connection: Pick<
      IntegrationConnection,
      "id" | "version" | "config" | "externalAccountId"
    >;
    readonly variant: "primary" | "secondary" | "outline";
    readonly onReplaced: (message: string) => void;
  },
) {
  const { translate } = useI18n();
  const save = useJiraSave();
  const [open, setOpen] = useState(false);
  const details = jiraDetailsOf(connection);
  const close = () => {
    save.reset();
    setOpen(false);
  };
  return (
    <>
      <UI.Button
        onClick={() => setOpen(true)}
        type="button"
        variant={variant}
      >
        {translate("integrations.jira.row.replaceToken")}
      </UI.Button>
      {open
        ? (
          <JiraConnectDialog
            checking={save.status === "checking"}
            failure={save.failure}
            initial={{ site: details.site, email: details.email ?? "" }}
            mode="replace"
            onClose={close}
            onSubmit={(values) =>
              void save.replace(connection, values).then((saved) => {
                if (saved === null) return;
                setOpen(false);
                onReplaced(
                  translate("integrations.jira.replaced", {
                    name: saved.connectedAs,
                  }),
                );
              })}
          />
        )
        : null}
    </>
  );
}
