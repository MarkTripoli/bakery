const RESTORE_WINDOW_MS = 15_000;

type Restore = { count: number; at: number };

let restores: Restore[] = [];

function dropStale(now: number) {
  restores = restores.filter((restore) =>
    restore.count > 0 && now - restore.at <= RESTORE_WINDOW_MS
  );
}

export function noteOwnUnreadRestore(count: number, now = Date.now()) {
  dropStale(now);
  if (count > 0) restores.push({ count, at: now });
}

export function arrivalsBeyondOwnRestores(
  increase: number,
  now = Date.now(),
): number {
  dropStale(now);
  let remaining = increase;
  for (const restore of restores) {
    const taken = Math.min(restore.count, remaining);
    restore.count -= taken;
    remaining -= taken;
  }
  dropStale(now);
  return remaining;
}

export function forgetOwnUnreadRestores() {
  restores = [];
}
