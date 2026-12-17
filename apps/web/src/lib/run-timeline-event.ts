import type { ReactNode } from "react";

export type RunTimelineEvent = {
  description?: ReactNode;
  id: string;
  status?:
    | "queued"
    | "active"
    | "waiting"
    | "failed"
    | "complete"
    | "canceled"
    | "skipped"
    | "blocked";
  scope?: "step" | "run" | "control";
  reason?: ReactNode;
  time?: string;
  timeLabel?: string;
  title: ReactNode;
  tone?: "muted";
};
