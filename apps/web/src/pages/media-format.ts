import type { Translator } from "@bakery/i18n";
import type { RunMediaResponse } from "../api/client.ts";
import { usd } from "../screens/usage/usage-money.ts";

export function durationText(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function moneyText(t: Translator, amount: string): string {
  return usd(
    amount,
    (smallest) => t("tasks.video.lessThanCent", { amount: smallest }),
  );
}

export function spendShare(
  read: Pick<RunMediaResponse, "spentUsd" | "capUsd">,
): number {
  const cap = Number(read.capUsd);
  return cap > 0 ? Number(read.spentUsd) / cap : 0;
}
