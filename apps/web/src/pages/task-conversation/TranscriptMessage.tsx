import type { ReactNode } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { MessageActions } from "@/components/ui/ai-elements-lazy";
import { ENTER } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { MarkdownPreview } from "@/components/markdown-preview";
import { useMarkdownLabels } from "../../app/text-content.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export type TranscriptMessageProps = Readonly<{
  id: string;
  author: string;
  time: string;
  dateTime: string;
  variant: "person" | "agent" | "system";
  mine: boolean;
  text?: string;
  children: ReactNode;
}>;

function CopyAction(
  { text, align }: Readonly<{ text: string; align?: "end" }>,
) {
  const { translate: t } = useI18n();
  return (
    <MessageActions
      text={text}
      actions={["copy"]}
      align={align}
      flush
      label={t("tasks.conversation.message.actions")}
      labels={{
        copy: t("tasks.conversation.message.copy"),
        copied: t("tasks.conversation.message.copied"),
        copyMessage: t("tasks.conversation.message.copyMessage"),
      }}
    />
  );
}

function AgentReply({ text }: Readonly<{ text: string }>) {
  const labels = useMarkdownLabels();
  return <MarkdownPreview text={text} labels={labels} />;
}

export function TranscriptMessage(
  { author, children, dateTime, id, mine, text, time, variant }:
    TranscriptMessageProps,
) {
  if (variant === "system") {
    return (
      <article
        data-message-id={id}
        data-variant="system"
        className="flex scroll-mt-6 items-baseline gap-2 px-1 text-xs leading-relaxed text-muted-foreground"
      >
        <span className="font-medium">{author}</span>
        <span className="min-w-0 break-words whitespace-pre-wrap">
          {children}
        </span>
        <time dateTime={dateTime} className="shrink-0 tabular-nums">
          {time}
        </time>
      </article>
    );
  }
  if (variant === "person") {
    return (
      <article
        data-message-id={id}
        data-variant="person"
        data-mine={mine || undefined}
        data-ui-message=""
        className={cn(
          "group/message flex scroll-mt-6 flex-col gap-1",
          mine ? "items-end" : "items-start",
          ENTER,
        )}
      >
        <header
          className={cn(
            "flex items-center gap-2 px-1 text-xs text-muted-foreground",
            mine && "sr-only",
          )}
        >
          {mine
            ? null
            : (
              <Avatar size="sm" aria-hidden="true" className="size-5">
                <AvatarFallback className="text-[10px] text-foreground">
                  {author.trim().charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
            )}
          <span className="font-medium">{author}</span>
          <time dateTime={dateTime} className="tabular-nums">{time}</time>
        </header>
        <div
          title={mine ? time : undefined}
          className={cn(
            "max-w-[80%] rounded-2xl px-4 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap",
            mine ? "bg-muted" : "border border-border/60 bg-background",
          )}
        >
          {children}
        </div>
        {text
          ? <CopyAction text={text} align={mine ? "end" : undefined} />
          : null}
      </article>
    );
  }
  return (
    <article
      data-message-id={id}
      data-variant="agent"
      data-ui-message=""
      className={cn("flex scroll-mt-6 flex-col gap-1 px-1", ENTER)}
    >
      <header className="sr-only">
        <span>{author}</span>
        <time dateTime={dateTime}>{time}</time>
      </header>
      {text
        ? (
          <div title={time} className="min-w-0">
            <AgentReply text={text} />
          </div>
        )
        : (
          <div
            title={time}
            className="text-sm leading-relaxed break-words whitespace-pre-wrap"
          >
            {children}
          </div>
        )}
      {text ? <CopyAction text={text} /> : null}
    </article>
  );
}
