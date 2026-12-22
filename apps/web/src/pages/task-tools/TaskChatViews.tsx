import { type ReactNode, useEffect, useState } from "react";
import { ArrowUpIcon, CheckIcon, MessageSquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ConversationTurnResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  AnsweringAgentChooser,
  AnsweringAgentForm,
} from "./AnsweringAgent.tsx";
import { MESSAGE_MAX } from "../task-conversation/Composer.tsx";
import { Notice } from "../task-conversation/Notice.tsx";

const ADDED_VISIBLE_MS = 3000;

export function ChatMessage(
  { actions, author, children, state, time, variant, ...rest }: Readonly<{
    author: string;
    time?: string;
    variant: "person" | "agent";
    state?: "sending" | "failed";
    actions?: ReactNode;
    children: ReactNode;
    "data-ui-region"?: string;
  }>,
) {
  const mine = variant === "person";
  return (
    <article
      data-variant={variant}
      data-state={state}
      className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}
      {...rest}
    >
      <header className="sr-only">
        <span>{author}</span>
        {time === undefined ? null : <time>{time}</time>}
      </header>
      <div
        title={time}
        className={cn(
          "text-sm leading-relaxed break-words whitespace-pre-wrap",
          mine ? "max-w-[85%] rounded-2xl bg-muted px-4 py-2" : "px-1",
          state === "sending" && "opacity-60",
          state === "failed" && "ring-1 ring-destructive/40",
        )}
      >
        {children}
      </div>
      {actions}
    </article>
  );
}

export function ChatLoading() {
  const { translate: t } = useI18n();
  return (
    <div
      aria-busy="true"
      role="status"
      aria-label={t("tasks.chat.loading")}
      data-ui-region="tool-chat-loading"
      className="flex flex-col gap-3"
    >
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="ml-auto h-9 w-1/2 rounded-2xl" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}

export function ChatLoadFailed({ onRetry }: Readonly<{ onRetry: () => void }>) {
  const { translate: t } = useI18n();
  return (
    <section
      role="alert"
      data-ui-region="tool-chat-error"
      className="m-auto flex max-w-sm flex-col items-center gap-2 py-6 text-center"
    >
      <h2 className="text-sm font-medium text-foreground">
        {t("tasks.chat.loadFailed.title")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t("tasks.chat.loadFailed.body")}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="mt-1 pointer-coarse:h-11"
        onClick={onRetry}
      >
        {t("tasks.tools.retry")}
      </Button>
    </section>
  );
}

export function ChatEmpty(
  { onSuggest }: Readonly<{ onSuggest: (question: string) => void }>,
) {
  const { translate: t } = useI18n();
  const suggestions = [
    t("tasks.chat.suggestion.left"),
    t("tasks.chat.suggestion.files"),
    t("tasks.chat.suggestion.try"),
  ];
  return (
    <section
      data-ui-region="tool-chat-empty"
      className="m-auto flex w-full max-w-sm flex-col items-center gap-2 py-6 text-center"
    >
      <MessageSquareIcon
        aria-hidden="true"
        className="size-6 text-muted-foreground"
      />
      <h2 className="text-sm font-medium text-foreground">
        {t("tasks.chat.empty.title")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t("tasks.chat.empty.body")}
      </p>
      <div
        data-ui-region="tool-chat-suggestions"
        className="mt-2 flex w-full flex-col gap-2"
      >
        {suggestions.map((question) => (
          <Button
            key={question}
            variant="outline"
            className="h-auto min-h-9 w-full py-2 whitespace-normal pointer-coarse:min-h-11"
            onClick={() => onSuggest(question)}
          >
            {question}
          </Button>
        ))}
      </div>
    </section>
  );
}

export function ChatPending() {
  const { translate: t } = useI18n();
  return (
    <ChatMessage
      author={t("tasks.chat.author.agent")}
      variant="agent"
      data-ui-region="tool-chat-pending"
    >
      <span
        role="status"
        className="inline-flex items-center gap-2 text-muted-foreground"
      >
        {t("tasks.chat.pending")}
        <span
          aria-hidden="true"
          data-ui-region="tool-chat-dots"
          className="inline-flex gap-1 *:size-1 *:rounded-full *:bg-muted-foreground *:motion-safe:animate-pulse"
        >
          <span />
          <span />
          <span />
        </span>
      </span>
    </ChatMessage>
  );
}

export function ChatNotice({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p
      data-ui-region="tool-chat-answerer-fallback"
      className="px-1 text-xs text-muted-foreground"
    >
      {children}
    </p>
  );
}

const FOLLOW_UP = "flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-sm";

export function ChatStopped(
  { onAskAgain }: Readonly<{ onAskAgain: () => void }>,
) {
  const { translate: t } = useI18n();
  return (
    <div data-ui-region="tool-chat-stopped" className={FOLLOW_UP}>
      <p className="text-muted-foreground">{t("tasks.chat.stopped")}</p>
      <Button
        variant="ghost"
        size="sm"
        className="pointer-coarse:h-11"
        onClick={onAskAgain}
      >
        {t("tasks.chat.askAgain")}
      </Button>
    </div>
  );
}

export function ChatNotSent(
  { onTryAgain }: Readonly<{ onTryAgain: () => void }>,
) {
  const { translate: t } = useI18n();
  return (
    <div
      data-ui-region="tool-chat-not-sent"
      className={cn(FOLLOW_UP, "justify-end")}
    >
      <p role="alert" className="text-destructive">{t("tasks.chat.notSent")}</p>
      <Button
        variant="ghost"
        size="sm"
        className="pointer-coarse:h-11"
        onClick={onTryAgain}
      >
        {t("tasks.chat.tryAgain")}
      </Button>
    </div>
  );
}

export function ChatAnswerFailed(
  { turn, reason, onAskAgain }: Readonly<{
    turn: ConversationTurnResponse;
    reason: string;
    onAskAgain: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  return (
    <div data-ui-region="tool-chat-failed" data-turn-id={turn.id}>
      <Notice
        tone="error"
        action={
          <Button
            variant="outline"
            size="xs"
            className="pointer-coarse:h-11"
            onClick={onAskAgain}
          >
            {t("tasks.chat.askAgain")}
          </Button>
        }
      >
        <p className="font-medium">{t("tasks.chat.failed.title")}</p>
        <p>{reason === "" ? t("tasks.chat.failed.fallback") : reason}</p>
      </Notice>
    </div>
  );
}

export function NoAnsweringAgentNotice(
  { admin, layout = "block", turnId, onAskAgain }: Readonly<{
    admin: boolean;
    layout?: "block" | "bar";
    turnId?: string;
    onAskAgain?: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  const bar = layout === "bar";
  return (
    <div
      data-ui-region="tool-chat-unconfigured"
      data-layout={layout}
      data-turn-id={turnId}
    >
      <Notice
        tone="warning"
        action={admin && bar
          ? (
            <AnsweringAgentChooser
              appearance="secondary"
              trigger={t("tasks.chat.unconfigured.pick")}
            />
          )
          : undefined}
      >
        <div className="flex flex-col gap-2">
          <div>
            <p className="font-medium">
              {t("tasks.chat.unconfigured.title")}
            </p>
            {admin && !bar ? null : (
              <p>
                {t(
                  admin
                    ? "tasks.chat.unconfigured.choose"
                    : "tasks.chat.unconfigured.member",
                )}
              </p>
            )}
          </div>
          {admin && !bar
            ? (
              <AnsweringAgentForm
                intro="tasks.chat.unconfigured.choose"
                saveLabel="tasks.chat.unconfigured.save"
                onSaved={() => onAskAgain?.()}
              />
            )
            : null}
        </div>
      </Notice>
    </div>
  );
}

export function ChatActionFailed() {
  const { translate: t } = useI18n();
  return (
    <Notice
      tone="error"
      role="alert"
      data-ui-region="tool-chat-action-failed"
    >
      {t("tasks.chat.actionFailed")}
    </Notice>
  );
}

export type ChatComposerProps = Readonly<{
  draft: string;
  onDraft: (value: string) => void;
  onSubmit: () => void;
  canAsk: boolean;
  tooLong: boolean;
  busy: boolean;
  stopDisabled: boolean;
  onStop: () => void;
  unavailable: boolean;
  hint?: ReactNode;
}>;

export function ChatComposer(props: ChatComposerProps) {
  const { translate: t } = useI18n();
  const { draft, canAsk, tooLong, busy, unavailable } = props;
  return (
    <form
      data-ui-region="tool-chat-composer"
      aria-label={t("tasks.chat.composer.label")}
      data-state={unavailable ? "disabled" : undefined}
      className="flex shrink-0 flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <div className="flex items-end gap-2 rounded-2xl border border-input bg-background py-1.5 pr-1.5 pl-3 shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <Textarea
          name="side-question"
          aria-label={t("tasks.chat.composer.label")}
          rows={1}
          value={draft}
          disabled={unavailable}
          placeholder={t("tasks.chat.composer.placeholder")}
          aria-invalid={tooLong || undefined}
          className="max-h-40 min-h-8 flex-1 resize-none border-0 bg-transparent px-0 py-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
          onChange={(event) => props.onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && canAsk) {
              event.preventDefault();
              props.onSubmit();
            }
          }}
        />
        {busy
          ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="pointer-coarse:h-11"
              disabled={props.stopDisabled}
              onClick={props.onStop}
            >
              {t("tasks.chat.composer.stop")}
            </Button>
          )
          : (
            <Button
              type="submit"
              size="sm"
              className="pointer-coarse:h-11"
              disabled={!canAsk}
            >
              <ArrowUpIcon aria-hidden="true" />
              {t("tasks.chat.composer.ask")}
            </Button>
          )}
      </div>
      <div
        data-slot="chat-footnote"
        className="px-1 text-xs text-muted-foreground"
      >
        {unavailable
          ? t("tasks.chat.composer.loadFirst")
          : tooLong
          ? (
            <span role="alert" className="text-destructive">
              {t("tasks.conversation.composer.tooLong", {
                max: String(MESSAGE_MAX),
              })}
            </span>
          )
          : props.hint ?? t("tasks.chat.composer.footnote")}
      </div>
    </form>
  );
}

export type SendToTaskState = "ready" | "pending" | "refused";

export function SendToTask(
  { state, onSend }: Readonly<{
    state: SendToTaskState;
    onSend: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), ADDED_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [added]);
  const blocked = state !== "ready";
  const button = (
    <Button
      variant="ghost"
      size="sm"
      aria-disabled={blocked || undefined}
      className="-ml-2 pointer-coarse:h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={() => {
        if (blocked) return;
        onSend();
        setAdded(true);
      }}
      data-ui-region="tool-chat-send-to-task"
    >
      {added
        ? <CheckIcon aria-hidden="true" />
        : <ArrowUpIcon aria-hidden="true" />}
      {added ? t("tasks.chat.sendToTask.added") : t("tasks.chat.sendToTask")}
    </Button>
  );
  if (!blocked) return <span role="status">{button}</span>;
  return (
    <div className="flex flex-col items-start">
      {button}
      {state === "refused"
        ? (
          <p className="text-xs text-muted-foreground">
            {t("tasks.chat.sendToTask.blocked")}
          </p>
        )
        : null}
    </div>
  );
}
