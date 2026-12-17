import {
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useId,
} from "react";
import { TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type SuggestionCardState =
  | "default"
  | "outdated"
  | "unknown"
  | "working";

export type SuggestionCardProps =
  & Omit<
    HTMLAttributes<HTMLElement>,
    "title" | "children" | "role" | "className" | "style"
  >
  & {
    state?: SuggestionCardState;
    selected?: boolean;
    onSelect?: () => void;
    heading: ReactNode;
    summary: ReactNode;
    origin: ReactNode;
    message?: ReactNode;
    error?: ReactNode;
    acceptLabel: string;
    rejectLabel: string;
    checkAgainLabel: string;
    onAccept?: () => void;
    onReject?: () => void;
    onCheckAgain?: () => void;
  };

export function SuggestionCard(
  {
    acceptLabel,
    checkAgainLabel,
    error,
    heading,
    message,
    onAccept,
    onCheckAgain,
    onReject,
    onSelect,
    origin,
    rejectLabel,
    selected = false,
    state = "default",
    summary,
    ...props
  }: SuggestionCardProps,
) {
  const busy = state === "working";
  const headingId = useId();
  const summaryId = useId();
  const select = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest("button")) onSelect?.();
  };
  const selectByKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect?.();
    }
  };
  return (
    <article
      aria-current={selected ? "true" : undefined}
      aria-labelledby={`${headingId} ${summaryId}`}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3 text-card-foreground",
        selected && "outline-2 outline-offset-2 outline-foreground",
        onSelect &&
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
      )}
      onClick={onSelect ? select : undefined}
      onKeyDown={onSelect ? selectByKey : undefined}
      tabIndex={onSelect ? 0 : undefined}
      {...props}
      data-slot="suggestion-card"
      data-state={state}
      data-variant={selected ? "selected" : "default"}
    >
      <h3
        className="m-0 text-xs font-medium"
        data-slot="suggestion-card-heading"
        id={headingId}
      >
        {heading}
      </h3>
      <div
        className="m-0 text-sm [overflow-wrap:anywhere]"
        data-slot="suggestion-card-summary"
        id={summaryId}
      >
        {summary}
      </div>
      <p
        className="m-0 text-xs text-muted-foreground [overflow-wrap:anywhere]"
        data-slot="suggestion-card-origin"
      >
        {origin}
      </p>
      {state === "outdated" || state === "unknown"
        ? (
          <p
            className="m-0 flex items-start gap-1 text-xs"
            data-slot="suggestion-card-message"
            role="status"
          >
            <TriangleAlertIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">{message}</span>
          </p>
        )
        : null}
      {error
        ? (
          <p
            className="m-0 flex items-start gap-1 text-xs text-destructive"
            data-slot="suggestion-card-message"
            data-tone="error"
            role="alert"
          >
            <TriangleAlertIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">{error}</span>
          </p>
        )
        : null}
      <div
        className="flex flex-wrap gap-2"
        data-slot="suggestion-card-actions"
      >
        {state === "default" || state === "working"
          ? (
            <Button
              aria-busy={busy || undefined}
              disabled={busy}
              onClick={onAccept}
            >
              {acceptLabel}
            </Button>
          )
          : null}
        {state === "unknown"
          ? (
            <Button onClick={onCheckAgain} variant="outline">
              {checkAgainLabel}
            </Button>
          )
          : null}
        <Button disabled={busy} onClick={onReject} variant="outline">
          {rejectLabel}
        </Button>
      </div>
    </article>
  );
}
