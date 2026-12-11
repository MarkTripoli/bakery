import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { CopyValueButton } from "../CopyValueButton.tsx";

export function CopyTokenDialog(
  { secret, onDone }: {
    readonly secret: string | null;
    readonly onDone: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <UI.Dialog
      data-testid="org-access-new-token"
      footer={
        <UI.Inline gap="compact" variant="end">
          <UI.Button
            data-testid="org-access-token-done"
            onClick={onDone}
            type="button"
            variant="secondary"
          >
            {translate("settings.orgAccess.token.done")}
          </UI.Button>
        </UI.Inline>
      }
      onOpenChange={(next) => {
        if (!next) onDone();
      }}
      open={secret !== null}
      title={translate("settings.orgAccess.token.copyTitle")}
      variant="form"
    >
      {secret === null ? null : (
        <UI.Stack gap="standard">
          <UI.InlineNotice tone="warning">
            {translate("settings.orgAccess.token.shownOnce")}
          </UI.InlineNotice>
          <UI.CodeBlock
            code={secret}
            data-testid="org-access-token-secret"
            variant="command"
          />
          <CopyValueButton
            label={translate("settings.orgAccess.token.copy")}
            value={secret}
          />
        </UI.Stack>
      )}
    </UI.Dialog>
  );
}
