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
  quiet: "bg-muted text-muted-foreground",
};

const DOT: Readonly<Record<TaskStatusTone, string>> = {
  active: "bg-sky-500 motion-safe:animate-pulse",
  attention: "bg-amber-500",
  done: "bg-emerald-500",
  failed: "bg-destructive",
  quiet: "bg-muted-foreground/60",
};

export function TaskStatusBadge(
  { children, tone, word }: Readonly<{
    tone: TaskStatusTone;
    word: TaskStatusWord;
    children: ReactNode;
  }>,
) {
  return (
    <Badge
      variant="secondary"
      data-ui-region="task-status"
      data-status={word}
      data-tone={tone}
      className={cn("h-6 max-w-full gap-1.5 rounded-full px-2.5", TONE[tone])}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", DOT[tone])}
      />
      <span className="truncate">{children}</span>
    </Badge>
  );
}
