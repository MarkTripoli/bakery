import type { HTMLAttributes, ReactNode } from "react";
import { HelpTip } from "@/components/help-tip";
import { cn } from "@/lib/utils";

export type StatTileProps =
  & Omit<HTMLAttributes<HTMLElement>, "className" | "style" | "title">
  & {
    value: ReactNode;
    label: string;
    detail?: ReactNode;
    help?: { readonly text: string; readonly label: string };
    action?: {
      readonly label: string;
      readonly onSelect: () => void;
      readonly selected?: boolean;
    };
    variant?: "default" | "readout";
  };

export function StatTile(
  { value, label, detail, help, action, variant = "default", ...props }:
    StatTileProps,
) {
  const readout = variant === "readout";
  const figure = cn(
    "tabular-nums wrap-anywhere",
    readout ? "text-3xl font-medium" : "text-base font-medium",
  );
  return (
    <section
      {...props}
      className={cn(
        "flex min-w-0 gap-1",
        readout ? "flex-none flex-col-reverse" : "flex-[1_1_12rem] flex-col",
        action?.selected &&
          "rounded-sm outline-2 outline-offset-4 outline-foreground",
      )}
      data-selected={action?.selected ? "true" : undefined}
      data-slot="stat-tile"
      data-state="default"
      data-variant={variant}
    >
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-1 text-muted-foreground",
          readout ? "text-xs tracking-wide uppercase" : "min-h-9 text-sm",
        )}
        data-slot="stat-tile-label"
      >
        <span className="min-w-0 wrap-anywhere">{label}</span>
        {help ? <HelpTip label={help.label}>{help.text}</HelpTip> : null}
      </div>
      {action
        ? (
          <button
            aria-label={action.label}
            aria-pressed={action.selected ?? false}
            className="-ms-1 min-h-9 cursor-pointer rounded-sm border border-transparent bg-transparent px-1 py-0 text-start hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11"
            data-slot="stat-tile-action"
            onClick={action.onSelect}
            type="button"
          >
            <span className={figure}>{value}</span>
          </button>
        )
        : <div className={figure} data-slot="stat-tile-value">{value}</div>}
      {detail
        ? (
          <div
            className="text-sm text-muted-foreground"
            data-slot="stat-tile-detail"
          >
            {detail}
          </div>
        )
        : null}
    </section>
  );
}
