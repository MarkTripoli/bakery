import { useEffect, useState } from "react";
import * as UI from "@bakery/ui";
import type { ConversationTurnResponse } from "../../api/client.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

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
        <UI.Button variant="outline" onClick={onRetry}>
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
              variant="outline"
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
      <UI.Button variant="text" onClick={onAskAgain}>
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
      <UI.Button variant="text" onClick={onTryAgain}>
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
        <UI.Button variant="outline" onClick={onAskAgain}>
          {t("tasks.chat.askAgain")}
        </UI.Button>
      }
    >
      <strong>{t("tasks.chat.failed.title")}</strong>
      <br />
      {reason === "" ? t("tasks.chat.failed.fallback") : reason}
    </UI.InlineNotice>
  );
}

export function SendToTask(
  { blockedReason, onSend }: Readonly<{
    blockedReason: string | null;
    onSend: () => void;
  }>,
) {
  const { translate: t } = useI18n();
  const phone = useShellViewport() === "phone";
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), ADDED_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [added]);
  const blocked = blockedReason !== null;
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
  return phone
    ? (
      <UI.Stack gap="none">
        {button}
        <UI.Text variant="muted">{blockedReason}</UI.Text>
      </UI.Stack>
    )
    : <UI.Tooltip content={blockedReason}>{button}</UI.Tooltip>;
}
