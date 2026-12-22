import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { formatDate } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import {
  conversationMessagesQueryOptions,
  conversationTurnsQueryOptions,
  effectiveAccessQueryOptions,
  sideChatQueryOptions,
} from "../../api/query.ts";
import { useLiveEvents } from "../../api/use-live-events.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { chronological, commandFailure } from "../task-conversation/model.ts";
import { MESSAGE_MAX } from "../task-conversation/Composer.tsx";
import { AnswererHint } from "./AnsweringAgent.tsx";
import {
  ChatActionFailed,
  ChatAnswerFailed,
  ChatComposer,
  ChatEmpty,
  ChatLoadFailed,
  ChatLoading,
  ChatMessage,
  ChatNotSent,
  NoAnsweringAgentNotice,
  ChatNotice,
  ChatPending,
  ChatStopped,
  SendToTask,
  type SendToTaskState,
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
  sendState: SendToTaskState;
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
    <div
      data-ui-region="tool-chat"
      role="region"
      aria-label={t("tasks.chat.label")}
      className="flex min-h-0 flex-1 flex-col gap-3 px-4"
    >
      {open.data
        ? <SideChat {...props} conversationId={open.data.id} />
        : open.isError
        ? (
          <>
            <div
              data-ui-region="tool-chat-thread"
              className="flex min-h-0 flex-1 flex-col overflow-y-auto"
            >
              <ChatLoadFailed onRetry={() => void open.refetch()} />
            </div>
            <ChatComposer
              draft=""
              onDraft={() => undefined}
              onSubmit={() => undefined}
              canAsk={false}
              tooLong={false}
              busy={false}
              stopDisabled
              onStop={() => undefined}
              unavailable
            />
          </>
        )
        : <ChatLoading />}
    </div>
  );
}

function SideChat(
  { conversationId, sendState, onSendToTask }: TaskChatToolProps & {
    conversationId: string;
  },
) {
  const { translate: t, locale, timeZone } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizationId = scope.organizationId;
  const online = useConnectivity() === "online";
  const messages = useInfiniteQuery(
    conversationMessagesQueryOptions(api, scope, conversationId),
  );
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const admin = access.data?.role === "admin";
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
  const [actionFailed, setActionFailed] = useState(false);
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
    setActionFailed(false);
    const result = await api.cancelConversationTurn({
      organizationId,
      turnId: liveTurn.id,
      version: liveTurn.version,
      idempotencyKey: crypto.randomUUID(),
    });
    await refresh();
    if (!alive.current) return;
    setStopping(false);
    if (!result.ok) setActionFailed(true);
  };
  const retryFailed = async (turnId: string, version: number) => {
    if (organizationId === null) return;
    setActionFailed(false);
    const result = await api.retryConversationTurn({
      organizationId,
      turnId,
      version,
      idempotencyKey: crypto.randomUUID(),
    });
    await refresh();
    if (alive.current && !result.ok) setActionFailed(true);
  };

  const time = (iso: string) =>
    formatDate(new Date(iso), locale, { timeZone, timeStyle: "short" });
  const empty = rows.length === 0 && unsent === null &&
    !messages.isPending;
  return (
    <>
      <div
        ref={logRef}
        role="log"
        aria-label={t("tasks.chat.thread")}
        data-ui-region="tool-chat-thread"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        {messages.isPending && !messages.isError
          ? <ChatLoading />
          : messages.isError && messages.data === undefined
          ? <ChatLoadFailed onRetry={() => void refresh()} />
          : empty
          ? <ChatEmpty onSuggest={(question) => void ask(question)} />
          : (
            <div className="mt-auto flex flex-col gap-4 py-1">
              {messages.hasNextPage
                ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="self-center pointer-coarse:h-11"
                    disabled={messages.isFetchingNextPage}
                    aria-busy={messages.isFetchingNextPage || undefined}
                    onClick={() => void messages.fetchNextPage()}
                  >
                    {t("tasks.conversation.loadEarlier")}
                  </Button>
                )
                : null}
              {rows.map((row) => {
                switch (row.kind) {
                  case "question":
                    return (
                      <ChatMessage
                        key={row.id}
                        author={t("tasks.chat.author.you")}
                        time={time(row.message.createdAt)}
                        variant="person"
                      >
                        {row.message.body}
                      </ChatMessage>
                    );
                  case "answer":
                    return (
                      <ChatMessage
                        key={row.id}
                        author={t("tasks.chat.author.agent")}
                        time={time(row.message.createdAt)}
                        variant="agent"
                        actions={
                          <SendToTask
                            state={sendState}
                            onSend={() =>
                              onSendToTask(
                                sendToTaskText(row.question, row.message.body),
                              )}
                          />
                        }
                      >
                        {row.message.body}
                      </ChatMessage>
                    );
                  case "notice":
                    return <ChatNotice key={row.id}>{row.body}</ChatNotice>;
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
                    if (row.unconfigured) {
                      return (
                        <NoAnsweringAgentNotice
                          key={row.id}
                          turnId={row.turn.id}
                          admin={admin}
                          onAskAgain={() =>
                            row.retryable
                              ? void retryFailed(row.turn.id, row.turn.version)
                              : void ask(row.question)}
                        />
                      );
                    }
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
              {actionFailed ? <ChatActionFailed /> : null}
              {unsent
                ? (
                  <>
                    <ChatMessage
                      author={t("tasks.chat.author.you")}
                      variant="person"
                      state={unsent.phase === "sending" ? "sending" : "failed"}
                    >
                      {unsent.text}
                    </ChatMessage>
                    {unsent.phase === "sending" ? <ChatPending /> : (
                      <ChatNotSent
                        onTryAgain={() => void ask(unsent.text, unsent.id)}
                      />
                    )}
                  </>
                )
                : null}
            </div>
          )}
      </div>
      <ChatComposer
        draft={draft}
        onDraft={setDraft}
        onSubmit={submit}
        canAsk={canAsk}
        tooLong={tooLong}
        busy={busy}
        stopDisabled={liveTurn === undefined || stopping}
        onStop={() => void stop()}
        unavailable={false}
        hint={<AnswererHint admin={admin} />}
      />
    </>
  );
}
