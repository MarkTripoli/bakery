import type { HTMLAttributes, ReactNode } from "react";
import { HelpTip } from "@/components/help-tip";
import { cn } from "@/lib/utils";

export function StatTile(
  { label, value, detail, help, action, className, ...props }:
    & Omit<HTMLAttributes<HTMLElement>, "children">
    & Readonly<{
      label: ReactNode;
      value: ReactNode;
      detail?: ReactNode;
      help?: Readonly<{ text: string; label: string }>;
      action?: Readonly<{
        label: string;
        onSelect: () => void;
        selected: boolean;
      }>;
    }>,
) {
  const selected = action?.selected === true;
  return (
    <section
      {...props}
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4 text-card-foreground",
        selected ? "border-primary bg-accent" : null,
        className,
      )}
      data-selected={selected ? "true" : undefined}
    >
      <div className="flex items-center gap-1 text-sm text-muted-foreground">
        <span>{label}</span>
        {help ? <HelpTip label={help.label}>{help.text}</HelpTip> : null}
      </div>
      {action
        ? (
          <button
            aria-label={action.label}
            aria-pressed={action.selected}
            className="self-start rounded-md text-left text-3xl font-semibold tracking-tight tabular-nums outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={action.onSelect}
            type="button"
          >
            {value}
          </button>
        )
        : <span className="text-base font-semibold break-words">{value}</span>}
      {detail === undefined || detail === null
        ? null
        : <div className="text-xs text-muted-foreground">{detail}</div>}
    </section>
  );
}
