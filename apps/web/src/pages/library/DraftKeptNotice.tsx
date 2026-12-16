import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "../task-conversation/Notice.tsx";

export function DraftKeptNotice(
  { version, pending, onRetry }: {
    readonly version: number;
    readonly pending: boolean;
    readonly onRetry: () => void;
  },
) {
  const { translate } = useI18n();
  return (
    <Notice role="alert" tone="error">
      <span className="flex flex-col gap-2">
        <span>{translate("library.workflow.draftKept", { version })}</span>
        <span className="flex flex-wrap items-center gap-2">
          <Button
            aria-busy={pending || undefined}
            disabled={pending}
            onClick={onRetry}
            variant="outline"
          >
            {pending
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("library.workflow.draftKeptRetry")}
          </Button>
        </span>
      </span>
    </Notice>
  );
}
