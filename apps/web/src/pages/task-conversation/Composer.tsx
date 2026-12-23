import { type ReactNode, useId } from "react";
import { ArrowUpIcon, LoaderCircleIcon, RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { MentionField } from "../../mentions/useMentionField.tsx";
import type { DraftIntent } from "./draft.ts";
import { Notice } from "./Notice.tsx";
import { useRunDock, useRunDockOutlet } from "../task-run-dock/run-dock.tsx";
import { NoMachineBanner, useNoMachine } from "../task-run-dock/no-machine.tsx";

export const MESSAGE_MAX = 20_000;
export const MESSAGE_FIELD_ID = "task-message-field";

export type ComposerProps = Readonly<{
  body: string;
  intent: DraftIntent;
  phase: "idle" | "sending" | "unknown" | "forbidden" | "error";
  offline: boolean;
  runActive: boolean;
  runPaused?: boolean;
  runBlocked?: boolean;
  mentionField: MentionField;
  modelPicker?: ReactNode;
  modelNote?: string | null;
  onIntent: (value: DraftIntent) => void;
  onSend: () => void;
  onRetry: () => void;
}>;

export function Composer(
  {
    body,
    intent,
    phase,
    offline,
    runActive,
    runPaused = false,
    runBlocked = false,
    mentionField,
    modelPicker = null,
    modelNote = null,
    onIntent,
    onSend,
    onRetry,
  }: ComposerProps,
) {
  const { translate: t } = useI18n();
  const phone = useShellViewport() === "phone";
  const id = useId();
  const dock = useRunDock();
  const startOffered = dock?.startOffered === true;
  const starting = startOffered && dock.starting;
  const startFields = useRunDockOutlet("startFields");
  const noMachine = useNoMachine();
  const tooLong = body.length > MESSAGE_MAX;
  const locked = phase === "sending" || phase === "unknown";
  const canSend = !locked && !offline && body.trim() !== "" && !tooLong &&
    phase !== "forbidden" && !mentionField.refused && !mentionField.blocked;
  const failedOffer = phase === "error" ? mentionField.failed : null;
  const reasonId = `${id}-reason`;
  const labelled = failedOffer !== null || mentionField.sendLabel !== null;
  const notice = phase === "unknown"
    ? {
      tone: "warning" as const,
      text: t("tasks.conversation.composer.unknown"),
    }
    : phase === "forbidden"
    ? {
      tone: "error" as const,
      text: t("tasks.conversation.composer.forbidden"),
    }
    : failedOffer !== null
    ? {
      tone: "error" as const,
      text: `${failedOffer.line} ${failedOffer.detail}`,
    }
    : phase === "error"
    ? { tone: "error" as const, text: t("tasks.conversation.composer.failed") }
    : null;
  const steering = runActive
    ? t(
      runPaused
        ? "tasks.conversation.steering.paused"
        : phone
        ? "tasks.conversation.steering.savedShort"
        : "tasks.conversation.steering.saved",
    )
    : null;
  return (
    <form
      data-ui-region="composer"
      aria-label={t("tasks.conversation.composer.label")}
      aria-busy={phase === "sending" || undefined}
      data-state={phase === "sending" ? "sending" : "default"}
      data-mode={starting ? "run" : "message"}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend && !starting) onSend();
      }}
    >
      {mentionField.notice !== null && (
        <Notice role="alert" tone="error">{mentionField.notice}</Notice>
      )}
      {runBlocked && (
        <Notice tone="warning">
          {t("tasks.conversation.steering.blocked")}
        </Notice>
      )}
      <div aria-atomic="true" aria-live="polite" role="status">
        {notice && <Notice role="none" tone={notice.tone}>{notice.text}
        </Notice>}
      </div>
      {startOffered && noMachine ? <NoMachineBanner /> : null}
      <div className="@container/composer relative rounded-3xl border bg-card shadow-sm transition-shadow focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/15">
        {mentionField.picker
          ? (
            <div className="absolute inset-x-0 bottom-full z-50 mb-1">
              {mentionField.picker}
            </div>
          )
          : null}
        {starting
          ? (
            <div
              {...startFields}
              className="flex max-h-[40dvh] flex-col gap-2 overflow-y-auto px-4 pt-3.5 pb-1 sm:max-h-none sm:overflow-visible"
            />
          )
          : null}
        <Textarea
          {...mentionField.fieldProps}
          hidden={starting}
          id={MESSAGE_FIELD_ID}
          name="message"
          aria-label={t("tasks.conversation.composer.label")}
          rows={1}
          placeholder={t(
            intent === "ask"
              ? "tasks.conversation.composer.placeholderAsk"
              : "tasks.conversation.composer.placeholder",
          )}
          readOnly={locked}
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong ? `${id}-error` : `${id}-draft`}
          className={cn(
            "max-h-60 min-h-12 resize-none rounded-3xl border-0 bg-transparent px-4 pt-3.5 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent",
            starting && "hidden",
          )}
          onKeyDown={(event) => {
            mentionField.fieldProps.onKeyDown(event);
            if (event.defaultPrevented) return;
            if (
              event.key === "Enter" && (event.metaKey || event.ctrlKey) &&
              canSend
            ) {
              event.preventDefault();
              onSend();
            }
          }}
        />
        {mentionField.row
          ? (
            <div className="flex flex-col gap-2 px-4 pb-2 text-sm">
              {mentionField.row}
            </div>
          )
          : null}
        <div className="flex flex-wrap items-center gap-2 px-2.5 pt-1 pb-2.5">
          <ToggleGroup
            type="single"
            size="sm"
            spacing={1}
            aria-label={t("tasks.conversation.intent.label")}
            className="*:rounded-full *:px-3 *:text-xs *:text-muted-foreground *:data-[state=on]:bg-muted *:data-[state=on]:text-foreground *:pointer-coarse:h-11"
            value={starting ? "run" : intent}
            onValueChange={(value) => {
              if (value === "run") dock?.setStarting(true);
              if (value === "ask" || value === "discuss") {
                dock?.setStarting(false);
                onIntent(value);
              }
            }}
          >
            <ToggleGroupItem
              value="ask"
              aria-label={t("tasks.conversation.intent.ask")}
              title={t("tasks.conversation.intent.askHint")}
            >
              {t("tasks.conversation.intent.ask")}
            </ToggleGroupItem>
            <ToggleGroupItem
              value="discuss"
              aria-label={t("tasks.conversation.intent.discuss")}
              title={t("tasks.conversation.intent.discussHint")}
            >
              {t("tasks.conversation.intent.discuss")}
            </ToggleGroupItem>
            {startOffered
              ? (
                <ToggleGroupItem
                  value="run"
                  aria-label={t("tasks.conversation.intent.run")}
                  title={t("tasks.conversation.intent.runHint")}
                >
                  {t("tasks.conversation.intent.run")}
                </ToggleGroupItem>
              )
              : null}
          </ToggleGroup>
          <div
            data-slot="composer-actions"
            className="ml-auto flex max-w-full min-w-0 items-center justify-end gap-1"
          >
            {starting || modelPicker === null
              ? null
              : (
                <div data-slot="composer-model" className="min-w-0">
                  {modelPicker}
                </div>
              )}
            {starting ? null : phase === "unknown"
              ? (
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0 rounded-full px-4 pointer-coarse:h-11"
                  onClick={onRetry}
                  disabled={offline}
                >
                  <RotateCwIcon aria-hidden="true" />
                  {t("tasks.conversation.composer.retry")}
                </Button>
              )
              : (
                <Button
                  type="submit"
                  size={labelled ? "sm" : "icon"}
                  className={cn(
                    "shrink-0 rounded-full",
                    labelled
                      ? "px-4 pointer-coarse:h-11"
                      : "size-9 pointer-coarse:size-11",
                  )}
                  aria-describedby={mentionField.sendReason !== null
                    ? reasonId
                    : undefined}
                  disabled={!canSend}
                  aria-busy={phase === "sending" || undefined}
                >
                  {phase === "sending"
                    ? (
                      <LoaderCircleIcon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : <ArrowUpIcon aria-hidden="true" />}
                  <span className={labelled ? undefined : "sr-only"}>
                    {phase === "sending"
                      ? mentionField.sendLabel !== null
                        ? t("mentions.offer.sending")
                        : t("tasks.conversation.composer.sending")
                      : failedOffer !== null
                      ? t("mentions.failed.retry")
                      : mentionField.sendLabel ??
                        t("tasks.conversation.composer.send")}
                  </span>
                </Button>
              )}
          </div>
        </div>
      </div>
      {steering !== null || mentionField.sendReason !== null || tooLong ||
          modelNote !== null
        ? (
          <p
            data-slot="composer-note"
            className="px-1 text-xs leading-relaxed text-muted-foreground"
          >
            {modelNote !== null
              ? (
                <span
                  data-slot="model-note"
                  role="status"
                  className="block text-amber-700 dark:text-amber-300"
                >
                  {modelNote}
                </span>
              )
              : null}
            {mentionField.sendReason !== null
              ? (
                <span id={reasonId} role="status" className="block">
                  {mentionField.sendReason}
                </span>
              )
              : null}
            {tooLong
              ? (
                <span
                  id={`${id}-error`}
                  role="alert"
                  className="block text-destructive"
                >
                  {t("tasks.conversation.composer.tooLong", {
                    max: String(MESSAGE_MAX),
                  })}
                </span>
              )
              : null}
            {steering !== null
              ? <span className="block">{steering}</span>
              : null}
          </p>
        )
        : null}
      <span id={`${id}-draft`} hidden>
        {t("tasks.conversation.composer.draft")}
      </span>
    </form>
  );
}
