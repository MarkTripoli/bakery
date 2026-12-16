import type { Translator } from "@bakery/i18n";
import { machineLine } from "./MachineList.tsx";
import type { MachineReason } from "./machine-state.ts";

export function bannerTitle(
  reason: MachineReason,
  machine: Parameters<typeof machineLine>[0] & {
    unsettledAttemptCount?: number;
  },
  translate: Translator,
): string {
  const unfinished = machine.unsettledAttemptCount;
  if (reason.kind !== "finishing" || unfinished === undefined) {
    return machineLine(machine, translate);
  }
  return unfinished === 0
    ? translate("machines.banner.finishedAll" as never)
    : translate("machines.banner.finishing" as never, { count: unfinished });
}

export function bannerBodyKey(
  reason: MachineReason,
  unfinished: number | undefined,
): string {
  if (reason.kind === "paused" && (unfinished ?? 0) > 0) {
    return "machines.banner.body.pausedWithWork";
  }
  return `machines.banner.body.${reason.kind}`;
}
