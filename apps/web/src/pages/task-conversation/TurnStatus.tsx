import { Button } from "@/components/ui/button";
import { ThinkingLoader } from "@/components/ui/thinking-loader-clean";
import type { ConversationTurnResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { Notice } from "./Notice.tsx";

export type TurnStatusProps = Readonly<{
  turn: ConversationTurnResponse;
  canceling: boolean;
  cancelConflict: boolean;
  offline: boolean;
  onCancel: () => void;
}>;

export function TurnStatus(
  { turn, canceling, cancelConflict, offline, onCancel }: TurnStatusProps,
) {
  const { translate: t } = useI18n();
  const cancelable = turn.status === "queued" || turn.status === "active";
  const text = turn.status === "queued"
    ? t("tasks.conversation.turn.queued")
    : turn.status === "active"
    ? t("tasks.conversation.turn.active")
    : t("tasks.conversation.turn.cancelRequested");
  return (
    <div
      data-ui-region="turn-status"
      data-turn={turn.status}
      className="flex flex-col gap-2"
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label={t("tasks.conversation.turn.status")}
        className="flex min-h-8 items-center gap-2 px-1 text-sm text-muted-foreground"
      >
        <ThinkingLoader
          phases={[text]}
          variant="plain"
          size="sm"
          className="min-w-0"
        />
        {cancelable
          ? (
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto pointer-coarse:h-11"
              disabled={canceling || offline}
              aria-busy={canceling || undefined}
              onClick={onCancel}
            >
              {t("tasks.conversation.turn.cancel")}
            </Button>
          )
          : null}
      </div>
      {cancelConflict && (
        <Notice tone="warning">
          {t("tasks.conversation.turn.cancelFailed")}
        </Notice>
      )}
    </div>
  );
}
