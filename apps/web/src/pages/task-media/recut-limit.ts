import type { RunMediaResponse } from "../../api/client.ts";

export function lastRecutRound(
  read: Pick<RunMediaResponse, "recutLimit" | "cuts">,
): boolean {
  return read.recutLimit !== null && read.cuts.length - 1 >= read.recutLimit;
}

export function stoppedAtRecutLimit(
  read: Pick<RunMediaResponse, "recutLimit" | "cuts"> | undefined,
  runStatus: string | undefined,
): boolean {
  return read !== undefined && runStatus === "canceled" &&
    read.cuts[0]?.decision === "request_changes" && lastRecutRound(read);
}

export function recuttingCut(
  read: Pick<RunMediaResponse, "recutLimit" | "cuts"> | undefined,
): number | null {
  const cut = read?.cuts[0];
  if (read === undefined || cut === undefined) return null;
  if (cut.decision !== "request_changes" || lastRecutRound(read)) return null;
  return cut.number + 1;
}
