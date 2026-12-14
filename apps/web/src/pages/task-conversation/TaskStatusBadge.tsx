import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { TaskStatusTone, TaskStatusWord } from "./task-status.ts";

const TONE: Readonly<Record<TaskStatusTone, string>> = {
  active: "bg-sky-500/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300",
  attention:
    "bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-200",
  done:
    "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  failed: "bg-destructive/10 text-destructive dark:bg-destructive/20",
  quiet: "bg-muted text-foreground/75",
};

const LINK_HOVER: Readonly<Record<TaskStatusTone, string>> = {
  active: "[a]:hover:bg-sky-500/20 dark:[a]:hover:bg-sky-400/25",
  attention: "[a]:hover:bg-amber-500/25 dark:[a]:hover:bg-amber-400/25",
  done: "[a]:hover:bg-emerald-500/20 dark:[a]:hover:bg-emerald-400/25",
  failed: "[a]:hover:bg-destructive/20 dark:[a]:hover:bg-destructive/30",
  quiet: "[a]:hover:bg-muted/80",
};

const DOT: Readonly<Record<TaskStatusTone, string>> = {
  active: "bg-sky-500 motion-safe:animate-pulse",
  attention: "bg-amber-500",
  done: "bg-emerald-500",
  failed: "bg-destructive",
  quiet: "bg-muted-foreground/60",
};

export function TaskStatusBadge(
  { children, href, onSelect, tone, word }: Readonly<{
    tone: TaskStatusTone;
    word: TaskStatusWord;
    href?: string;
    onSelect?: () => void;
    children: ReactNode;
  }>,
) {
  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", DOT[tone])}
      />
      <span className="min-w-0 wrap-break-word">{children}</span>
    </>
  );
  const shape = cn(
    "h-auto min-h-6 max-w-full gap-1.5 rounded-2xl px-2.5 py-0.5 text-left whitespace-normal",
    TONE[tone],
  );
  if (href === undefined) {
    return (
      <Badge
        variant="secondary"
        data-ui-region="task-status"
        data-status={word}
        data-tone={tone}
        className={shape}
      >
        {content}
      </Badge>
    );
  }
  return (
    <Badge
      asChild
      variant="secondary"
      data-ui-region="task-status"
      data-status={word}
      data-tone={tone}
      className={cn(
        shape,
        LINK_HOVER[tone],
        "underline-offset-2 hover:underline",
      )}
    >
      <a
        href={href}
        onClick={(event) => {
          if (onSelect === undefined) return;
          event.preventDefault();
          onSelect();
        }}
      >
        {content}
      </a>
    </Badge>
  );
}
