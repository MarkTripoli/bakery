import type { HTMLAttributes, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

export type Tone =
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "information";

const TONE_CLASS: Readonly<Record<Tone, string>> = {
  neutral: "",
  success: "border-success/40 text-success",
  warning: "border-warning/40 text-warning",
  danger: "",
  information: "border-primary/40 text-primary",
};

export function ToneBadge(
  { tone, children, ...props }:
    & HTMLAttributes<HTMLSpanElement>
    & Readonly<{ tone: Tone; children: ReactNode }>,
) {
  return (
    <Badge
      {...props}
      data-variant={tone}
      variant={tone === "danger"
        ? "destructive"
        : tone === "neutral"
        ? "secondary"
        : "outline"}
      className={TONE_CLASS[tone]}
    >
      {children}
    </Badge>
  );
}
