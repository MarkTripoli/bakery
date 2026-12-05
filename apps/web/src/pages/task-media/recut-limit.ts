import { useSyncExternalStore } from "react";
import type { RunMediaResponse } from "../../api/client.ts";

export const RECUT_POLL_LIMIT_MS = 10 * 60_000;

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

const slowRecuts = new Map<string, number>();
const slowListeners = new Set<() => void>();

export function markRecutSlow(runId: string, cut: number | null): void {
  if ((slowRecuts.get(runId) ?? null) === cut) return;
  if (cut === null) slowRecuts.delete(runId);
  else slowRecuts.set(runId, cut);
  for (const listener of slowListeners) listener();
}

const openPanes = new Set<string>();

export function markPaneOpen(runId: string, open: boolean): void {
  if (openPanes.has(runId) === open) return;
  if (open) openPanes.add(runId);
  else openPanes.delete(runId);
  for (const listener of slowListeners) listener();
}

export function usePaneOpen(runId: string | null): boolean {
  return useSyncExternalStore(
    subscribeSlowRecuts,
    () => runId !== null && openPanes.has(runId),
    () => false,
  );
}

function subscribeSlowRecuts(listener: () => void): () => void {
  slowListeners.add(listener);
  return () => slowListeners.delete(listener);
}

export function useRecutSlow(runId: string | null): number | null {
  return useSyncExternalStore(
    subscribeSlowRecuts,
    () => runId === null ? null : slowRecuts.get(runId) ?? null,
    () => null,
  );
}
