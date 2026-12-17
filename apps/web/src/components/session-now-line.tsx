import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { IconGlyph, type IconGlyphName } from "@/components/icon-glyph";

export type SessionNowLineTone = "active" | "idle" | "danger" | "warning";

const MARK_TONE: Record<SessionNowLineTone, string> = {
  active: "text-primary",
  idle: "text-muted-foreground",
  danger: "text-destructive",
  warning: "text-amber-600 dark:text-amber-400",
};

export function SessionNowLine(
  { action, children, edge, icon, onSelect, tone }: Readonly<{
    tone: SessionNowLineTone;
    children: ReactNode;
    icon?: IconGlyphName;
    edge?: string;
    onSelect?: () => void;
    action?: ReactNode;
  }>,
) {
  const text = (
    <span
      className={cn(
        "ui-session-now__text min-w-0 flex-1",
        tone === "active" && "motion-safe:animate-pulse",
      )}
    >
      {children}
    </span>
  );
  return (
    <p
      className="ui-session-now flex min-h-8 items-center gap-2 font-sans text-sm text-muted-foreground"
      data-tone={tone}
      data-variant={tone}
      data-state="default"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-ui-component="sessionNowLine"
    >
      <span
        className={cn(
          "ui-session-now__mark inline-flex size-4 shrink-0 items-center justify-center",
          MARK_TONE[tone],
        )}
        aria-hidden="true"
      >
        {icon
          ? <IconGlyph name={icon} size="small" />
          : <span className="size-2 rounded-full bg-current" />}
      </span>
      {onSelect
        ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ui-session-now__select h-auto min-w-0 flex-1 justify-start px-0 py-0 text-start font-normal whitespace-normal text-inherit hover:bg-transparent hover:underline"
            onClick={onSelect}
          >
            {text}
          </Button>
        )
        : text}
      {edge
        ? (
          <span
            className="ui-session-now__elapsed shrink-0 text-xs tabular-nums"
            aria-hidden="true"
          >
            {edge}
          </span>
        )
        : null}
      {action}
    </p>
  );
}
