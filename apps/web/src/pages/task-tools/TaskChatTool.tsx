import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import {
  conversationMessagesQueryOptions,
  conversationTurnsQueryOptions,
  sideChatQueryOptions,
} from "../../api/query.ts";
import { useLiveEvents } from "../../api/use-live-events.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { chronological, commandFailure } from "../task-conversation/model.ts";
import { MESSAGE_MAX } from "../task-conversation/Composer.tsx";
import {
  ChatAnswerFailed,
  ChatEmpty,
  ChatLoadFailed,
  ChatLoading,
  ChatNotSent,
  ChatPending,
  ChatStopped,
  SendToTask,
} from "./TaskChatViews.tsx";
import {
  livePendingTurn,
  sendToTaskText,
  sideChatRows,
} from "./side-chat-model.ts";

const ANSWER_POLL_MS = 3000;

type Outbox = Readonly<{
  id: string;
  text: string;
  phase: "sending" | "notSent";
}>;

export type TaskChatToolProps = Readonly<{
  taskId: string;
  taskTitle: string;
  sendBlockedReason: string | null;
  onSendToTask: (text: string) => void;
}>;

export function TaskChatTool(props: TaskChatToolProps) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const open = useQuery({
    ...sideChatQueryOptions(api, scope, props.taskId, props.taskTitle),
    enabled: scope.organizationId !== null,
  });
  return (
    <div data-ui-region="tool-chat" aria-label={t("tasks.chat.thread")}>
      {open.data
        ? <SideChat {...props} conversationId={open.data.id} />
        : open.isError
        ? (
          <>
            <div data-ui-region="tool-chat-thread">
              <ChatLoadFailed onRetry={() => void open.refetch()} />
            </div>
            <UI.MessageComposer
              data-ui-region="tool-chat-composer"
              aria-label={t("tasks.chat.composer.label")}
              state="disabled"
              field={
                <textarea
                  name="side-question"
                  aria-label={t("tasks.chat.composer.label")}
                  rows={1}
                  disabled
                  placeholder={t("tasks.chat.composer.placeholder")}
                />
              }
              send={
                <UI.Button type="submit" disabled>
                  <UI.IconGlyph name="arrow" size="small" />
                  {t("tasks.chat.composer.ask")}
                </UI.Button>
              }
              footnote={t("tasks.chat.composer.loadFirst")}
            />
          </>
        )
        : <ChatLoading />}
    </div>
  );
}

function SideChat(
  { conversationId, sendBlockedReason, onSendToTask }: TaskChatToolProps & {
    conversationId: string;
  },
) {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizationId = scope.organizationId;
  const online = useConnectivity() === "online";
  const messages = useInfiniteQuery(
    conversationMessagesQueryOptions(api, scope, conversationId),
  );
  const turnsQuery = conversationTurnsQueryOptions(api, scope, conversationId);
  const turns = useQuery(turnsQuery);
  const refresh = async () => {
    await Promise.all([messages.refetch(), turns.refetch()]);
  };
  const refreshNow = useRef(refresh);
  refreshNow.current = refresh;
  useLiveEvents(
    [{ type: "conversation", id: conversationId }],
    () => void refresh(),
  );
  const [draft, setDraft] = useState("");
  const [outbox, setOutbox] = useState<Outbox | null>(null);
  const [stopping, setStopping] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const transcript = chronological(messages.data?.pages ?? []);
  const turnItems = turns.data?.items ?? [];
  const rows = sideChatRows(transcript, turnItems);
  const liveTurn = livePendingTurn(turnItems);
  const unsent = outbox !== null &&
      !transcript.some((message) => message.clientMessageId === outbox.id)
    ? outbox
    : null;
  const busy = liveTurn !== undefined || unsent?.phase === "sending";
  const answering = liveTurn !== undefined;
  useEffect(() => {
    if (!answering) return;
    const timer = setInterval(() => void refreshNow.current(), ANSWER_POLL_MS);
    return () => clearInterval(timer);
  }, [answering]);
  const tooLong = draft.length > MESSAGE_MAX;
  const canAsk = !busy && online && !tooLong && draft.trim() !== "" &&
    organizationId !== null;

  const logRef = useRef<HTMLDivElement>(null);
  const rowCount = rows.length + (unsent ? 1 : 0);
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [rowCount, busy]);

  const ask = async (text: string, id: string = crypto.randomUUID()) => {
    if (organizationId === null) return;
    setOutbox({ id, text, phase: "sending" });
    const result = await api.createMessage({
      organizationId,
      conversationId,
      idempotencyKey: id,
      input: {
        body: text.trim(),
        clientMessageId: id,
        intent: "agent_request",
      },
    });
    if (!alive.current) return;
    if (result.ok) {
      await refresh();
      if (alive.current) setOutbox(null);
      return;
    }
    setOutbox({
      id: commandFailure(result.error) === "unknown" ? id : crypto.randomUUID(),
      text,
      phase: "notSent",
    });
  };
  const submit = () => {
    if (!canAsk) return;
    const text = draft;
    setDraft("");
    void ask(text);
  };
  const stop = async () => {
    if (organizationId === null || liveTurn === undefined || stopping) return;
    setStopping(true);
    await api.cancelConversationTurn({
      organizationId,
      turnId: liveTurn.id,
      version: liveTurn.version,
      idempotencyKey: crypto.randomUUID(),
    });
    await refresh();
    if (alive.current) setStopping(false);
  };
  const retryFailed = async (turnId: string, version: number) => {
    if (organizationId === null) return;
    await api.retryConversationTurn({
      organizationId,
      turnId,
      version,
      idempotencyKey: crypto.randomUUID(),
    });
    await refresh();
  };

  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" })
      .format(new Date(iso));
  const empty = rows.length === 0 && unsent === null &&
    !messages.isPending;
  return (
    <>
      <div
        ref={logRef}
        role="log"
        aria-label={t("tasks.chat.thread")}
        data-ui-region="tool-chat-thread"
      >
        {messages.isPending && !messages.isError
          ? <ChatLoading />
          : messages.isError && messages.data === undefined
          ? <ChatLoadFailed onRetry={() => void refresh()} />
          : empty
          ? <ChatEmpty onSuggest={(question) => void ask(question)} />
          : (
            <UI.Stack gap="standard">
              {messages.hasNextPage
                ? (
                  <UI.Button
                    variant="text"
                    loading={messages.isFetchingNextPage}
                    onClick={() => void messages.fetchNextPage()}
                  >
                    {t("tasks.conversation.loadEarlier")}
                  </UI.Button>
                )
                : null}
              {rows.map((row) => {
                switch (row.kind) {
                  case "question":
                    return (
                      <UI.ConversationMessage
                        key={row.id}
                        author={t("tasks.chat.author.you")}
                        timestamp={time(row.message.createdAt)}
                        variant="person"
                      >
                        {row.message.body}
                      </UI.ConversationMessage>
                    );
                  case "answer":
                    return (
                      <UI.ConversationMessage
                        key={row.id}
                        author={t("tasks.chat.author.agent")}
                        timestamp={time(row.message.createdAt)}
                        variant="agent"
                        appearance="plain"
                        actions={
                          <SendToTask
                            blockedReason={sendBlockedReason}
                            onSend={() =>
                              onSendToTask(
                                sendToTaskText(row.question, row.message.body),
                              )}
                          />
                        }
                      >
                        {row.message.body}
                      </UI.ConversationMessage>
                    );
                  case "pending":
                    return <ChatPending key={row.id} />;
                  case "stopped":
                    return (
                      <ChatStopped
                        key={row.id}
                        onAskAgain={() => void ask(row.question)}
                      />
                    );
                  case "failed":
                    return (
                      <ChatAnswerFailed
                        key={row.id}
                        turn={row.turn}
                        reason={row.reason}
                        onAskAgain={() =>
                          row.retryable
                            ? void retryFailed(row.turn.id, row.turn.version)
                            : void ask(row.question)}
                      />
                    );
                }
              })}
              {unsent
                ? (
                  <>
                    <UI.ConversationMessage
                      author={t("tasks.chat.author.you")}
                      variant="person"
                      state={unsent.phase === "sending" ? "sending" : "failed"}
                    >
                      {unsent.text}
                    </UI.ConversationMessage>
                    {unsent.phase === "sending" ? <ChatPending /> : (
                      <ChatNotSent
                        onTryAgain={() => void ask(unsent.text, unsent.id)}
                      />
                    )}
                  </>
                )
                : null}
            </UI.Stack>
          )}
      </div>
      <UI.MessageComposer
        data-ui-region="tool-chat-composer"
        aria-label={t("tasks.chat.composer.label")}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        field={
          <textarea
            name="side-question"
            aria-label={t("tasks.chat.composer.label")}
            rows={1}
            value={draft}
            placeholder={t("tasks.chat.composer.placeholder")}
            aria-invalid={tooLong || undefined}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && canAsk) {
                event.preventDefault();
                submit();
              }
            }}
          />
        }
        send={busy
          ? (
            <UI.Tooltip align="end" content={t("tasks.chat.composer.stopHint")}>
              <UI.Button
                variant="outline"
                disabled={liveTurn === undefined || stopping}
                onClick={() => void stop()}
              >
                {t("tasks.chat.composer.stop")}
              </UI.Button>
            </UI.Tooltip>
          )
          : (
            <UI.Button type="submit" disabled={!canAsk}>
              <UI.IconGlyph name="arrow" size="small" />
              {t("tasks.chat.composer.ask")}
            </UI.Button>
          )}
        footnote={tooLong
          ? (
            <span role="alert">
              {t("tasks.conversation.composer.tooLong", {
                max: String(MESSAGE_MAX),
              })}
            </span>
          )
          : t("tasks.chat.composer.footnote")}
      />
    </>
  );
}
