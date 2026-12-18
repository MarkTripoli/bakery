import type { ReactNode } from "react";
import type { Tone } from "@/components/tone-badge";
import {
  StatusDot as PanelStatusDot,
  type Tone as PanelTone,
} from "@/components/ui/panel";

export type StatusTone = Tone;

const PANEL_TONE: Record<StatusTone, PanelTone> = {
  neutral: "neutral",
  success: "success",
  warning: "warning",
  danger: "danger",
  information: "info",
};

export function StatusDot(
  { tone, children }: Readonly<{ tone: StatusTone; children: ReactNode }>,
) {
  return <PanelStatusDot tone={PANEL_TONE[tone]}>{children}</PanelStatusDot>;
}
