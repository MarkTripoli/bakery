import { AppDialog } from "@/components/app-dialog";
import { Notice } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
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
    <AppDialog
      data-testid="org-access-new-token"
      footer={
        <Button
          className="pointer-coarse:h-11"
          data-testid="org-access-token-done"
          onClick={onDone}
          type="button"
          variant="secondary"
        >
          {translate("settings.orgAccess.token.done")}
        </Button>
      }
      onOpenChange={(next) => {
        if (!next) onDone();
      }}
      open={secret !== null}
      title={translate("settings.orgAccess.token.copyTitle")}
    >
      {secret === null ? null : (
        <div className="flex flex-col gap-4">
          <Notice tone="warning">
            {translate("settings.orgAccess.token.shownOnce")}
          </Notice>
          <pre
            className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap"
            data-testid="org-access-token-secret"
          >
            <code>{secret}</code>
          </pre>
          <CopyValueButton
            label={translate("settings.orgAccess.token.copy")}
            value={secret}
          />
        </div>
      )}
    </AppDialog>
  );
}
