import { useId, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { Notice } from "./Notice.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { QuestionOption } from "./model.ts";

export type QuestionPhase =
  | "idle"
  | "sending"
  | "unknown"
  | "forbidden"
  | "conflict"
  | "error";

export type QuestionAnswerProps = Readonly<{
  id: string;
  prompt: string;
  status: "open" | "answered" | "withdrawn" | "expired" | "superseded";
  options: readonly QuestionOption[];
  allowFreeText: boolean;
  /** Recorded answer text for an answered question. */
  answered: string;
  /** Name of the teammate who answered, or null when unknown or the reader. */
  answeredBy?: string | null;
  phase: QuestionPhase;
  offline: boolean;
  /** Option chosen before the reader picks one; a design fixture sets it. */
  defaultOptionId?: string;
  /** `inline` is the work queue inspector body; `pane` the conversation. */
  layout?: "inline" | "pane";
  onAnswer: (answer: { optionId?: string; text?: string }) => void;
  onRetry: () => void;
}>;

/** A durable question: open ones are answerable, others show the record. */
export function QuestionAnswer(
  {
    id,
    prompt,
    status,
    options,
    allowFreeText,
    answered,
    answeredBy = null,
    phase,
    offline,
    defaultOptionId,
    layout = "pane",
    onAnswer,
    onRetry,
  }: QuestionAnswerProps,
) {
  const { translate: t } = useI18n();
  const group = useId();
  const [optionId, setOptionId] = useState<string | undefined>(
    defaultOptionId,
  );
  const [text, setText] = useState("");
  const open = status === "open";
  const showText = allowFreeText || options.length === 0;
  const locked = phase === "sending" || phase === "unknown";
  const ready = optionId !== undefined || text.trim() !== "";
  const disabledReason = locked
    ? null
    : offline
    ? t("tasks.conversation.question.offline")
    : !ready
    ? t(
      options.length === 0
        ? "tasks.conversation.question.writeFirst"
        : "tasks.conversation.question.chooseFirst",
    )
    : null;
  const serverStatus = status === "answered"
    ? "answered"
    : status === "open"
    ? "open"
    : "expired";
  const cardStatus = phase === "conflict" ? "conflict" : serverStatus;
  const notice = phase === "conflict"
    ? t("tasks.conversation.question.conflict")
    : phase === "forbidden"
    ? t("tasks.conversation.question.forbidden")
    : phase === "error"
    ? t("tasks.conversation.question.failed")
    : phase === "unknown"
    ? t("tasks.conversation.question.unknown")
    : status === "expired" || status === "withdrawn" || status === "superseded"
    ? t("tasks.conversation.question.expired")
    : null;
  const statusLabel = t(`tasks.conversation.question.status.${serverStatus}`);
  const description = open
    ? t("tasks.conversation.question.resume")
    : answeredBy !== null && status === "answered"
    ? t("tasks.conversation.question.answeredBy", { name: answeredBy })
    : null;
  return (
    <article
      aria-atomic={phase === "conflict" ? "true" : undefined}
      aria-live={phase === "conflict" ? "polite" : undefined}
      data-question-id={id}
      data-slot="question"
      data-state={cardStatus}
      data-ui-component="questionCard"
      data-variant={options.length === 0 ? "text" : "singleChoice"}
      tabIndex={-1}
      className="flex flex-col gap-2 text-sm text-foreground"
    >
      <p className="text-xs text-muted-foreground">
        {layout === "pane" && (
          <>
            <span>{t("tasks.conversation.question.heading")}</span>
            <span aria-hidden="true">{" · "}</span>
          </>
        )}
        <span data-slot="question-status">{statusLabel}</span>
      </p>
      <h3 id={`${group}-prompt`} className="text-sm font-medium">
        {prompt}
      </h3>
      {open && options.length > 0 && (
        <RadioGroup
          aria-labelledby={`${group}-prompt`}
          className="gap-0"
          disabled={locked}
          value={optionId ?? ""}
          onValueChange={setOptionId}
        >
          {options.map((option) => (
            <label
              key={option.id}
              className="flex min-h-7 cursor-pointer items-center gap-2 py-0.5 text-sm has-disabled:cursor-default pointer-coarse:min-h-11"
            >
              <RadioGroupItem value={option.id} />
              <span className="min-w-0">{option.label}</span>
            </label>
          ))}
        </RadioGroup>
      )}
      {open && showText && (
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${group}-text`}
            className="text-xs text-muted-foreground"
          >
            {t("tasks.conversation.question.freeText")}
          </label>
          <Textarea
            id={`${group}-text`}
            name="answer"
            rows={2}
            value={text}
            readOnly={locked}
            onChange={(event) => setText(event.currentTarget.value)}
          />
        </div>
      )}
      {(layout === "pane" || notice) && (
        <div
          aria-atomic="true"
          aria-live="polite"
          role="status"
          className="empty:-mt-2"
        >
          {notice && (
            <Notice
              role="none"
              tone={phase === "unknown" ? "warning" : "error"}
            >
              {notice}
            </Notice>
          )}
        </div>
      )}
      {description !== null && (
        <p className="text-xs text-muted-foreground">{description}</p>
      )}
      {open && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {phase === "unknown"
            ? (
              <Button
                size="sm"
                className="pointer-coarse:h-11"
                onClick={onRetry}
                disabled={offline}
              >
                {t("tasks.conversation.question.retry")}
              </Button>
            )
            : (
              <>
                <Button
                  size="sm"
                  className="pointer-coarse:h-11"
                  aria-busy={phase === "sending" || undefined}
                  aria-describedby={disabledReason === null
                    ? undefined
                    : `${group}-why`}
                  disabled={!ready || locked || offline}
                  onClick={() =>
                    onAnswer({
                      ...(optionId === undefined ? {} : { optionId }),
                      ...(text.trim() === "" ? {} : { text: text.trim() }),
                    })}
                >
                  {phase === "sending" && (
                    <LoaderCircleIcon
                      aria-hidden="true"
                      className="animate-spin"
                    />
                  )}
                  {phase === "sending"
                    ? t("tasks.conversation.question.sending")
                    : t("tasks.conversation.question.answer")}
                </Button>
                {disabledReason !== null && (
                  <p
                    id={`${group}-why`}
                    className="text-xs text-muted-foreground"
                  >
                    {disabledReason}
                  </p>
                )}
              </>
            )}
        </div>
      )}
      {answered && (
        <section
          aria-label={t("tasks.conversation.question.answeredLabel")}
          className="flex flex-col gap-0.5"
        >
          <span className="text-xs text-muted-foreground">
            {t("tasks.conversation.question.answeredLabel")}
          </span>
          <div className="text-sm">{answered}</div>
        </section>
      )}
    </article>
  );
}
