import type { ReactNode } from "react";
import { BotIcon } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

export type TranscriptMessageProps = Readonly<{
  id: string;
  author: string;
  time: string;
  dateTime: string;
  variant: "person" | "agent" | "system";
  mine: boolean;
  children: ReactNode;
}>;

export function TranscriptMessage(
  { author, children, dateTime, id, mine, time, variant }:
    TranscriptMessageProps,
) {
  if (variant === "system") {
    return (
      <article
        data-message-id={id}
        data-variant="system"
        className="flex scroll-mt-6 items-baseline justify-center gap-2 px-6 text-center text-xs leading-relaxed text-muted-foreground"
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
        className={cn(
          "flex scroll-mt-6 flex-col gap-1",
          mine ? "items-end" : "items-start",
        )}
      >
        <header className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">{author}</span>
          <time dateTime={dateTime} className="tabular-nums">{time}</time>
        </header>
        <div
          className={cn(
            "max-w-[85%] rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap",
            mine
              ? "rounded-br-md bg-primary/[0.07] dark:bg-primary/15"
              : "rounded-bl-md bg-muted",
          )}
        >
          {children}
        </div>
      </article>
    );
  }
  return (
    <article
      data-message-id={id}
      data-variant="agent"
      className="flex scroll-mt-6 flex-col gap-2"
    >
      <header className="flex items-center gap-2 text-xs text-muted-foreground">
        <Avatar size="sm" aria-hidden="true" className="size-5 rounded-md">
          <AvatarFallback className="rounded-md bg-foreground text-background">
            <BotIcon className="size-3.5" />
          </AvatarFallback>
        </Avatar>
        <span className="font-medium text-foreground">{author}</span>
        <time dateTime={dateTime} className="tabular-nums">{time}</time>
      </header>
      <div className="text-[15px] leading-relaxed break-words whitespace-pre-wrap">
        {children}
      </div>
    </article>
  );
}
