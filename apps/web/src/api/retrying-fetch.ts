import { useSyncExternalStore } from "react";

export const RECONNECT_BUDGET_MS = 60_000;
const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 8_000;
const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

export type ReconnectingStore = {
  readonly begin: () => () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => boolean;
};

export function createReconnectingStore(): ReconnectingStore {
  let waiting = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    begin() {
      waiting += 1;
      if (waiting === 1) notify();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        waiting -= 1;
        if (waiting === 0) notify();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => waiting > 0,
  };
}

export const reconnectingStore = createReconnectingStore();

export function useReconnecting(): boolean {
  return useSyncExternalStore(
    reconnectingStore.subscribe,
    reconnectingStore.getSnapshot,
    () => false,
  );
}

export type RetryingFetchOptions = {
  readonly budgetMs?: number;
  readonly random?: () => number;
  readonly sleep?: (delayMs: number, signal?: AbortSignal) => Promise<void>;
  readonly store?: ReconnectingStore;
};

function abortableSleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    if (signal?.aborted) finish();
    else signal?.addEventListener("abort", finish, { once: true });
  });
}

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  const method = init?.method ??
    (typeof Request !== "undefined" && input instanceof Request
      ? input.method
      : "GET");
  return method.toUpperCase();
}

function signalOf(
  input: RequestInfo | URL,
  init?: RequestInit,
): AbortSignal | undefined {
  if (init?.signal) return init.signal;
  return typeof Request !== "undefined" && input instanceof Request
    ? input.signal
    : undefined;
}

function isDroppedConnection(error: unknown): boolean {
  return error instanceof TypeError;
}

export function createRetryingFetch(
  baseFetch: typeof fetch,
  options: RetryingFetchOptions = {},
): typeof fetch {
  const budgetMs = options.budgetMs ?? RECONNECT_BUDGET_MS;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? abortableSleep;
  const store = options.store ?? reconnectingStore;
  return async (input, init) => {
    if (!IDEMPOTENT_METHODS.has(methodOf(input, init))) {
      return await baseFetch(input, init);
    }
    const signal = signalOf(input, init);
    let waitedMs = 0;
    let endReconnecting: (() => void) | undefined;
    try {
      for (let attempt = 0;; attempt += 1) {
        let response: Response | undefined;
        let failure: unknown;
        try {
          response = await baseFetch(input, init);
          if (response.status !== 503) return response;
        } catch (error) {
          if (signal?.aborted || !isDroppedConnection(error)) throw error;
          failure = error;
        }
        const base = Math.min(
          BACKOFF_BASE_MS * 2 ** attempt,
          BACKOFF_MAX_MS,
        );
        const delayMs = Math.round(base * (0.5 + random() / 2));
        if (signal?.aborted || waitedMs + delayMs > budgetMs) {
          if (response) return response;
          throw failure;
        }
        waitedMs += delayMs;
        endReconnecting ??= store.begin();
        await sleep(delayMs, signal);
        if (signal?.aborted) {
          if (response) return response;
          throw failure;
        }
      }
    } finally {
      endReconnecting?.();
    }
  };
}
