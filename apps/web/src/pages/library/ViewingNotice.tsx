import { InfoIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function ViewingNotice(
  { version, backLabel, onBack, onUse }: {
    readonly version: number;
    readonly backLabel: string;
    readonly onBack: () => void;
    readonly onUse: (() => void) | null;
  },
) {
  const { translate } = useI18n();
  return (
    <Alert
      data-testid="editor-viewing"
      data-variant="information"
      role="status"
    >
      <InfoIcon aria-hidden="true" />
      <AlertDescription className="flex flex-col gap-2 text-foreground">
        <p className="text-sm">
          {translate("library.editor.view.notice", { version })}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={onBack} variant="outline">
            {backLabel}
          </Button>
          {onUse === null ? null : (
            <Button onClick={onUse} variant="outline">
              {translate("library.workflow.versions.use")}
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}
