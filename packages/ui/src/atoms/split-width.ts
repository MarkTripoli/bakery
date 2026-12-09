import { useSyncExternalStore } from "react";

export const SPLIT_STORAGE_KEY = "bakery.split.v1";
export const SPLIT_LIST_SHARE = 0.4;
export const SPLIT_LIST_MIN = 440;
export const SPLIT_VIEWER_MIN = 360;
export const SPLIT_BREAKPOINT = 1100;

const SHARE_MIN = 0.2;
const SHARE_MAX = 0.8;

export function parseSplitShare(raw: string | null): number {
  if (raw === null) return SPLIT_LIST_SHARE;
  const value = Number(raw);
  return Number.isFinite(value) && value >= SHARE_MIN && value <= SHARE_MAX
    ? value
    : SPLIT_LIST_SHARE;
}

export function listWidth(share: number, width: number): number {
  const most = Math.max(SPLIT_LIST_MIN, width - SPLIT_VIEWER_MIN);
  return Math.round(Math.min(most, Math.max(SPLIT_LIST_MIN, share * width)));
}

function read(): number {
  try {
    return parseSplitShare(
      globalThis.localStorage?.getItem(SPLIT_STORAGE_KEY) ?? null,
    );
  } catch {
    return SPLIT_LIST_SHARE;
  }
}

let saved = read();
const listeners = new Set<() => void>();

function publish(next: number) {
  saved = next;
  listeners.forEach((listener) => listener());
  try {
    globalThis.localStorage?.setItem(SPLIT_STORAGE_KEY, String(next));
  } catch {
    return;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSplitShare() {
  const share = useSyncExternalStore(subscribe, () => saved, () => saved);
  return {
    share,
    resize: (listPixels: number, width: number) =>
      publish(
        Math.min(SHARE_MAX, Math.max(SHARE_MIN, listPixels / width)),
      ),
    reset: () => publish(SPLIT_LIST_SHARE),
  };
}
