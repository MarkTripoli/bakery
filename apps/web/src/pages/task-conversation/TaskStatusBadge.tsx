import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { TaskStatusTone, TaskStatusWord } from "./task-status.ts";

const TONE: Readonly<Record<TaskStatusTone, string>> = {
  active: "text-muted-foreground",
  attention: "text-amber-800 dark:text-amber-200",
  done: "text-muted-foreground",
  failed: "text-destructive",
  quiet: "text-muted-foreground",
};

const LINK_HOVER: Readonly<Record<TaskStatusTone, string>> = {
  active: "[a]:hover:bg-muted",
  attention: "[a]:hover:bg-amber-500/15",
  done: "[a]:hover:bg-muted",
  failed: "[a]:hover:bg-destructive/10",
  quiet: "[a]:hover:bg-muted",
};

const DOT: Readonly<Record<TaskStatusTone, string>> = {
  active: "bg-sky-500 motion-safe:animate-pulse",
  attention: "bg-amber-500",
  done: "bg-emerald-500",
  failed: "bg-destructive",
  quiet: "bg-muted-foreground/60",
};

export function TaskStatusBadge(
  { children, href, oneLine = false, onSelect, tone, word }: Readonly<{
    tone: TaskStatusTone;
    word: TaskStatusWord;
    oneLine?: boolean;
    href?: string;
    onSelect?: () => void;
    children: ReactNode;
  }>,
) {
  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])}
      />
      <span
        className={oneLine ? "min-w-0 truncate" : "min-w-0 wrap-break-word"}
      >
        {children}
      </span>
    </>
  );
  const shape = cn(
    "h-auto min-h-6 max-w-full gap-1.5 rounded-md bg-transparent px-1.5 py-0.5 text-left text-xs font-normal",
    oneLine
      ? "min-w-0 shrink justify-start whitespace-nowrap"
      : "whitespace-normal",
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
