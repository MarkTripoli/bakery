import type { HTMLAttributes, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type StatusTone =
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "information";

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
    <span
      {...props}
      data-slot="status-dot"
      data-variant={DOT_VARIANT[tone]}
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-foreground",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full", DOT_FILL[tone])}
      />
      {children}
    </span>
  );
}

const BADGE_CLASS: Record<StatusTone, string> = {
  neutral: "",
  success: "border-success/40 text-success",
  warning: "border-warning/40 text-warning",
  danger: "",
  information: "border-primary/40 text-primary",
};

export function ToneBadge(
  { tone, children, ...props }:
    & HTMLAttributes<HTMLSpanElement>
    & Readonly<{ tone: StatusTone; children: ReactNode }>,
) {
  return (
    <Badge
      {...props}
      variant={tone === "danger"
        ? "destructive"
        : tone === "neutral"
        ? "secondary"
        : "outline"}
      className={BADGE_CLASS[tone]}
    >
      {children}
    </Badge>
  );
}
