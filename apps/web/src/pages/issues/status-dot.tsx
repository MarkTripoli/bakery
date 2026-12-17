import type { HTMLAttributes, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { Tone } from "@/components/tone-badge";

export type StatusTone = Tone;

const DOT_FILL: Record<StatusTone, string> = {
  neutral: "bg-muted-foreground",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  information: "bg-primary",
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
    <Badge
      variant="ghost"
      {...props}
      data-slot="status-dot"
      data-variant={DOT_VARIANT[tone]}
      className={cn(
        "h-auto gap-1.5 rounded-none px-0 py-0 text-foreground hover:bg-transparent hover:text-foreground",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full", DOT_FILL[tone])}
      />
      {children}
    </Badge>
  );
}
