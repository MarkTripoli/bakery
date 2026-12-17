import { type FormEvent, useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ArrowUpIcon } from "lucide-react";
import { LoadingButton } from "@/components/loading-button";
import { Notice } from "@/components/page-layout";
import { Textarea } from "@/components/ui/textarea";
import { useBakeryApi } from "../../api/context.tsx";
import {
  conversationMessagesQueryOptions,
  conversationParticipantsQueryOptions,
  conversationQueryOptions,
  notificationGetQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { focusAfterPaint } from "../../app/focus.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useSession } from "../../app/session-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  type LandingSearch,
  parseLanding,
} from "../../notifications/landing.ts";
import { landOn } from "../../notifications/landed.ts";
import { useLandingArrival } from "../../notifications/useLandingArrival.ts";
import { useLandingMessageSearch } from "../../notifications/useLandingMessageSearch.ts";
import { useTaskLanding } from "../../notifications/useTaskLanding.ts";
import { chronological, participantsOf } from "../task-conversation/model.ts";
import { TranscriptMessage } from "../task-conversation/TranscriptMessage.tsx";
import { SharedArrival, SharedFrame, SharedLoading } from "./SharedFrame.tsx";
import { SharedUnavailable } from "./SharedUnavailable.tsx";

const POLL_MS = 15_000;
const MESSAGE_MAX = 20_000;

const inView = (element: HTMLElement | null) => {
  (element?.closest("form") ?? element)?.scrollIntoView({ block: "nearest" });
  return element;
};

export function SharedConversationPage(
  { conversationId, message, landing: current, stripLanding }: {
    conversationId: string;
    message: string | undefined;
    landing: LandingSearch;
    stripLanding: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const session = useSession();
  const landing = useRef(current).current;
  const { translate: t, locale, timeZone } = useI18n();
  const organizationId = scope.organizationId;
  const principalId = session.identity?.principalId ?? null;
  const scoped = organizationId !== null;
  const messages = useInfiniteQuery({
    ...conversationMessagesQueryOptions(api, scope, conversationId),
    enabled: scoped,
    refetchInterval: POLL_MS,
  });
  const participants = useQuery({
    ...conversationParticipantsQueryOptions(api, scope, conversationId),
    enabled: scoped,
  });
  const conversation = useQuery({
    ...conversationQueryOptions(api, scope, conversationId),
    enabled: scoped,
    retry: false,
  });
  const notification = useQuery({
    ...notificationGetQueryOptions(api, scope, landing.n ?? ""),
    enabled: landing.n !== undefined && scoped,
  });
  const heading = conversation.data?.title ||
    (notification.data?.destination.available === true
      ? notification.data.destination.title
      : t("tasks.conversation.heading"));
  const anchored = parseLanding(landing.at);
  const targetId = landing.gone === true
    ? null
    : message ?? (anchored?.kind === "message" ? anchored.id : null);
  const { loaded } = useLandingMessageSearch(messages, targetId);
  const landed = useTaskLanding(
    { ...landing, at: targetId === null ? undefined : `message:${targetId}` },
    scoped && messages.data !== undefined &&
      (targetId === null || loaded || messages.isError),
  );
  const outlined = useRef(false);
  useEffect(() => {
    if (!loaded || targetId === null || landing.gone === true) return;
    if (outlined.current) return;
    outlined.current = landOn(
      document.querySelector(`[data-message-id="${targetId}"]`),
    );
  }, [landing.gone, loaded, targetId]);
  const arrival = useLandingArrival({
    search: landing,
    ready: messages.data !== undefined &&
      (targetId === null || landed.settled),
    strip: stripLanding,
  });

  const [body, setBody] = useState("");
  const [phase, setPhase] = useState<"idle" | "sending" | "failed">("idle");
  const [empty, setEmpty] = useState(false);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const sendId = useRef<string | null>(null);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (organizationId === null || phase === "sending") return;
    if (body.trim() === "") {
      setEmpty(true);
      focusAfterPaint(() => field.current);
      return;
    }
    if (body.length > MESSAGE_MAX) return;
    const id = sendId.current ?? crypto.randomUUID();
    sendId.current = id;
    field.current?.focus();
    setPhase("sending");
    const result = await api.createMessage({
      organizationId,
      conversationId,
      idempotencyKey: id,
      input: {
        body: body.trim(),
        clientMessageId: id,
        intent: "discussion",
      },
    });
    if (result.ok) {
      sendId.current = null;
      setBody("");
      setPhase("idle");
      await messages.refetch();
    } else {
      setPhase("failed");
    }
    focusAfterPaint(() => inView(field.current));
  };

  if (messages.isError && messages.data === undefined) {
    return <SharedUnavailable kind="conversation" landing={landing} />;
  }
  const transcript = chronological(messages.data?.pages ?? []);
  const people = participantsOf(
    transcript.map((item) =>
      item.messageType === "user" ? item.authorId : null
    ),
    participants.data?.items ?? [],
    principalId,
    (id) =>
      id === principalId
        ? t("tasks.conversation.author.you")
        : t("tasks.conversation.author.member"),
  );
  const author = (item: (typeof transcript)[number]) =>
    item.messageType === "user"
      ? item.authorId === principalId
        ? t("tasks.conversation.author.you")
        : people.find((person) => person.id === item.authorId)?.name ??
          t("tasks.conversation.author.member")
      : item.messageType === "system"
      ? t("tasks.conversation.author.system")
      : t("tasks.conversation.author.agent");
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(iso));
  const tooLong = body.length > MESSAGE_MAX;
  const partGone = landing.gone === true || landed.missing;
  const readStatus = conversation.isError
    ? failureStatus(conversation.error)
    : null;
  const outsider = readStatus === 403 || readStatus === 404;
  const readFailed = conversation.isError && !outsider;
  const notice = outsider
    ? partGone
      ? `${t("notifications.landing.partGone")} ${
        t("shared.conversation.notice" as never)
      }`
      : t("shared.conversation.notice" as never)
    : partGone
    ? t("notifications.landing.partGone")
    : null;
  const composerNotice = phase === "failed"
    ? t("tasks.conversation.composer.failed")
    : empty
    ? t("shared.conversation.reply.empty" as never)
    : tooLong
    ? t("tasks.conversation.composer.tooLong", {
      max: String(MESSAGE_MAX),
    })
    : null;
  return (
    <SharedFrame
      crumb={heading ?? undefined}
      navigation="inbox"
      testId="shared-conversation-page"
      title={heading}
      notice={notice}
    >
      <SharedArrival>{arrival}</SharedArrival>
      {readFailed && (
        <Notice
          action={
            <LoadingButton
              variant="outline"
              loading={conversation.isFetching}
              onClick={() => void conversation.refetch()}
            >
              {t("core.actions.retry")}
            </LoadingButton>
          }
          role="alert"
          tone="error"
        >
          {t("shared.conversation.readFailed" as never)}
        </Notice>
      )}
      {messages.data === undefined
        ? <SharedLoading />
        : (
          <div className="flex min-w-0 flex-col gap-4">
            {messages.hasNextPage
              ? (
                <LoadingButton
                  variant="outline"
                  className="self-start"
                  loading={messages.isFetchingNextPage}
                  onClick={() => void messages.fetchNextPage()}
                >
                  {t("tasks.conversation.loadEarlier")}
                </LoadingButton>
              )
              : null}
            {transcript.map((item) => (
              <TranscriptMessage
                key={item.id}
                id={item.id}
                author={author(item)}
                time={time(item.createdAt)}
                dateTime={item.createdAt}
                mine={false}
                variant={item.messageType === "user"
                  ? "person"
                  : item.messageType === "system"
                  ? "system"
                  : "agent"}
              >
                {item.body}
              </TranscriptMessage>
            ))}
          </div>
        )}
      <form
        aria-label={t("shared.conversation.reply.label" as never)}
        aria-busy={phase === "sending" || undefined}
        data-state={phase === "sending" ? "sending" : "default"}
        className="flex flex-col gap-2"
        onSubmit={(event) => void send(event)}
      >
        {composerNotice === null ? null : (
          <Notice role="alert" tone="error">
            {composerNotice}
          </Notice>
        )}
        <div className="flex items-end gap-2 rounded-3xl border bg-card p-2 shadow-sm focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/15">
          <Textarea
            ref={field}
            name="message"
            aria-label={t("shared.conversation.reply.label" as never)}
            rows={1}
            placeholder={t("shared.conversation.reply.placeholder" as never)}
            value={body}
            readOnly={phase === "sending"}
            aria-invalid={tooLong || empty || undefined}
            className="max-h-60 min-h-10 flex-1 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
            onChange={(event) => {
              setBody(event.target.value);
              setEmpty(false);
              if (phase === "failed") setPhase("idle");
            }}
          />
          <LoadingButton type="submit" loading={phase === "sending"}>
            {phase === "sending" ? null : <ArrowUpIcon aria-hidden="true" />}
            {t(
              phase === "sending"
                ? "tasks.conversation.composer.sending"
                : "tasks.conversation.composer.send",
            )}
          </LoadingButton>
        </div>
      </form>
    </SharedFrame>
  );
}
