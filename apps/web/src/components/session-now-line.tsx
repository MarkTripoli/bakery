import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { IconGlyph, type IconGlyphName } from "@/components/icon-glyph";

export type SessionNowLineTone = "active" | "idle" | "danger" | "warning";

const MARK_TONE: Record<SessionNowLineTone, string> = {
  active: "text-primary",
  idle: "text-muted-foreground",
  danger: "text-(--status-red)",
  warning: "text-(--status-amber)",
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
        "min-w-0 flex-[1_1_min-content] break-words",
        tone === "active" && "motion-safe:animate-pulse",
      )}
      data-part="now-text"
    >
      {children}
    </span>
  );
  return (
    <p
      className={cn(
        "m-0 flex min-h-8 flex-wrap items-center gap-2 px-1 [font:var(--text-small)] text-(--ink-secondary)",
        tone === "danger" && "items-start py-2 text-(--ink-primary)",
      )}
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
          "inline-flex size-4 flex-none items-center justify-center",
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
            className="h-auto min-w-0 flex-[1_1_min-content] cursor-pointer justify-start border-0 bg-transparent p-0 text-start font-[inherit] whitespace-normal text-inherit hover:bg-transparent hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent) pointer-coarse:min-h-(--target-coarse)"
            onClick={onSelect}
          >
            {text}
          </Button>
        )
        : text}
      {edge
        ? (
          <span
            className="flex-none [font:var(--text-small)] text-(--ink-secondary) tabular-nums"
            data-part="elapsed"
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
