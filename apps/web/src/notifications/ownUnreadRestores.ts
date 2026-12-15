const RESTORE_WINDOW_MS = 15_000;

type Restore = { count: number; at: number };

export type OwnUnreadRestore = {
  settle(count: number): void;
  cancel(): void;
};

const restoresByScope = new Map<string, Restore[]>();

function liveRestores(scopeKey: string, now: number): Restore[] {
  const live = (restoresByScope.get(scopeKey) ?? []).filter((restore) =>
    restore.count > 0 && now - restore.at <= RESTORE_WINDOW_MS
  );
  if (live.length === 0) restoresByScope.delete(scopeKey);
  else restoresByScope.set(scopeKey, live);
  return live;
}

export function noteOwnUnreadRestore(
  scopeKey: string,
  count: number,
  now = Date.now(),
): OwnUnreadRestore {
  const live = liveRestores(scopeKey, now);
  const restore: Restore = { count: Math.max(count, 0), at: now };
  if (restore.count > 0) restoresByScope.set(scopeKey, [...live, restore]);
  return {
    settle(settled) {
      restore.count = Math.max(Math.min(restore.count, settled), 0);
    },
    cancel() {
      restore.count = 0;
    },
  };
}

export function arrivalsBeyondOwnRestores(
  scopeKey: string,
  increase: number,
  now = Date.now(),
): number {
  let remaining = increase;
  for (const restore of liveRestores(scopeKey, now)) {
    const taken = Math.min(restore.count, remaining);
    restore.count -= taken;
    remaining -= taken;
  }
  liveRestores(scopeKey, now);
  return remaining;
}

export function forgetOwnUnreadRestores() {
  restoresByScope.clear();
}
