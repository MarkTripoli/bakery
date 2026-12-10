import { type ReactNode, useEffect, useState } from "react";
import * as UI from "@bakery/ui";
import type { ConversationTurnResponse } from "../../api/client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  AnsweringAgentChooser,
  AnsweringAgentForm,
} from "./AnsweringAgent.tsx";
import { MESSAGE_MAX } from "../task-conversation/Composer.tsx";

const ADDED_VISIBLE_MS = 3000;

export function ChatLoading() {
  const { translate: t } = useI18n();
  return (
    <UI.Stack
      gap="compact"
      aria-busy="true"
      role="status"
      aria-label={t("tasks.chat.loading")}
      data-ui-region="tool-chat-loading"
    >
      <UI.Skeleton shape="row" />
      <UI.Skeleton shape="row" />
      <UI.Skeleton shape="row" />
    </UI.Stack>
  );
}

export function ChatLoadFailed({ onRetry }: Readonly<{ onRetry: () => void }>) {
  const { translate: t } = useI18n();
  return (
    <UI.ErrorState
      data-ui-region="tool-chat-error"
      title={t("tasks.chat.loadFailed.title")}
      description={t("tasks.chat.loadFailed.body")}
      action={
        <UI.Button variant="secondary" onClick={onRetry}>
          {t("tasks.tools.retry")}
        </UI.Button>
      }
    />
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
    <UI.EmptyState
      layout="centered"
      data-ui-region="tool-chat-empty"
      icon={<UI.IconGlyph name="chat" size="large" />}
      title={t("tasks.chat.empty.title")}
      description={t("tasks.chat.empty.body")}
      action={
        <UI.Stack gap="compact" data-ui-region="tool-chat-suggestions">
          {suggestions.map((question) => (
            <UI.Button
              key={question}
              variant="secondary"
              onClick={() => onSuggest(question)}
            >
              {question}
            </UI.Button>
          ))}
        </UI.Stack>
      }
    />
  );
}

export function ChatPending() {
  const { translate: t } = useI18n();
  return (
    <UI.ConversationMessage
      author={t("tasks.chat.author.agent")}
      variant="agent"
      appearance="plain"
      data-ui-region="tool-chat-pending"
    >
      <span role="status">
        {t("tasks.chat.pending")}
        <span aria-hidden="true" data-ui-region="tool-chat-dots">
          <span />
          <span />
          <span />
        </span>
      </span>
    </UI.ConversationMessage>
  );
}

export function ChatStopped(
  { onAskAgain }: Readonly<{ onAskAgain: () => void }>,
) {
  const { translate: t } = useI18n();
  return (
    <UI.Inline variant="flow" data-ui-region="tool-chat-stopped">
      <UI.Text variant="muted">{t("tasks.chat.stopped")}</UI.Text>
      <UI.Button variant="quiet" onClick={onAskAgain}>
        {t("tasks.chat.askAgain")}
      </UI.Button>
    </UI.Inline>
  );
}

export function ChatNotSent(
  { onTryAgain }: Readonly<{ onTryAgain: () => void }>,
) {
  const { translate: t } = useI18n();
  return (
    <UI.Inline variant="flow" data-ui-region="tool-chat-not-sent">
      <UI.Text variant="error" role="alert">{t("tasks.chat.notSent")}</UI.Text>
      <UI.Button variant="quiet" onClick={onTryAgain}>
        {t("tasks.chat.tryAgain")}
      </UI.Button>
    </UI.Inline>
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
    <UI.InlineNotice
      tone="error"
      data-ui-region="tool-chat-failed"
      data-turn-id={turn.id}
      actionLayout="below"
      action={
        <UI.Button variant="secondary" onClick={onAskAgain}>
          {t("tasks.chat.askAgain")}
        </UI.Button>
      }
    >
      <UI.Stack gap="none">
        <UI.Text variant="strong">{t("tasks.chat.failed.title")}</UI.Text>
        <UI.Text>
          {reason === "" ? t("tasks.chat.failed.fallback") : reason}
        </UI.Text>
      </UI.Stack>
    </UI.InlineNotice>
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
    <UI.InlineNotice
      tone="warning"
      layout={layout}
      data-ui-region="tool-chat-unconfigured"
      data-turn-id={turnId}
      actionLayout="below"
      action={admin && bar
        ? (
          <AnsweringAgentChooser
            appearance="secondary"
            trigger={t("tasks.chat.unconfigured.pick")}
          />
        )
        : undefined}
    >
      <UI.Stack gap="compact">
        <UI.Stack gap="none">
          <UI.Text variant="strong">
            {t("tasks.chat.unconfigured.title")}
          </UI.Text>
          {admin && !bar ? null : (
            <UI.Text>
              {t(
                admin
                  ? "tasks.chat.unconfigured.choose"
                  : "tasks.chat.unconfigured.member",
              )}
            </UI.Text>
          )}
        </UI.Stack>
        {admin && !bar
          ? (
            <AnsweringAgentForm
              intro="tasks.chat.unconfigured.choose"
              saveLabel="tasks.chat.unconfigured.save"
              onSaved={() => onAskAgain?.()}
            />
          )
          : null}
      </UI.Stack>
    </UI.InlineNotice>
  );
}

export function ChatActionFailed() {
  const { translate: t } = useI18n();
  return (
    <UI.InlineNotice
      tone="error"
      role="alert"
      data-ui-region="tool-chat-action-failed"
    >
      {t("tasks.chat.actionFailed")}
    </UI.InlineNotice>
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
    <UI.MessageComposer
      data-ui-region="tool-chat-composer"
      aria-label={t("tasks.chat.composer.label")}
      state={unavailable ? "disabled" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
      field={
        <textarea
          name="side-question"
          aria-label={t("tasks.chat.composer.label")}
          rows={1}
          value={draft}
          disabled={unavailable}
          placeholder={t("tasks.chat.composer.placeholder")}
          aria-invalid={tooLong || undefined}
          onChange={(event) => props.onDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && canAsk) {
              event.preventDefault();
              props.onSubmit();
            }
          }}
        />
      }
      send={busy
        ? (
          <UI.Button
            variant="secondary"
            disabled={props.stopDisabled}
            onClick={props.onStop}
          >
            {t("tasks.chat.composer.stop")}
          </UI.Button>
        )
        : (
          <UI.Button type="submit" disabled={!canAsk}>
            <UI.IconGlyph name="arrow" size="small" />
            {t("tasks.chat.composer.ask")}
          </UI.Button>
        )}
      footnote={unavailable
        ? t("tasks.chat.composer.loadFirst")
        : tooLong
        ? (
          <span role="alert">
            {t("tasks.conversation.composer.tooLong", {
              max: String(MESSAGE_MAX),
            })}
          </span>
        )
        : props.hint ?? t("tasks.chat.composer.footnote")}
    />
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
    <UI.Button
      variant="quiet"
      state={blocked ? "disabled" : undefined}
      aria-disabled={blocked || undefined}
      onClick={() => {
        if (blocked) return;
        onSend();
        setAdded(true);
      }}
      data-ui-region="tool-chat-send-to-task"
    >
      <UI.IconGlyph name={added ? "check" : "arrow"} size="small" />
      {added ? t("tasks.chat.sendToTask.added") : t("tasks.chat.sendToTask")}
    </UI.Button>
  );
  if (!blocked) return <span role="status">{button}</span>;
  return (
    <UI.Stack gap="none">
      {button}
      {state === "refused"
        ? (
          <UI.Text variant="muted">
            {t("tasks.chat.sendToTask.blocked")}
          </UI.Text>
        )
        : null}
    </UI.Stack>
  );
}
