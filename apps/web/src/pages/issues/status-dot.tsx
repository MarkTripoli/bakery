import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Tone } from "@/components/tone-badge";

export type StatusTone = Tone;

const DOT_COLOR: Record<StatusTone, string> = {
  neutral: "text-faint",
  success: "text-success",
  warning: "text-orange",
  danger: "text-danger",
  information: "text-info",
};

const DOT_VARIANT: Record<StatusTone, string> = {
  neutral: "neutral",
  success: "success",
  warning: "warning",
  danger: "destructive",
  information: "information",
};

export function StatusDot(
  { tone, children, className, ...props }:
    & HTMLAttributes<HTMLSpanElement>
    & Readonly<{ tone: StatusTone; children: ReactNode }>,
) {
  return (
    <span
      {...props}
      data-slot="status-dot"
      data-variant={DOT_VARIANT[tone]}
      className={cn(
        "inline-flex w-fit items-center gap-2.5 text-sm text-foreground",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 shrink-0 rounded-full bg-current",
          DOT_COLOR[tone],
        )}
      />
      {children}
    </span>
  );
}
