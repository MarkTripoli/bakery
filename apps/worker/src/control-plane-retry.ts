export const CONTROL_PLANE_RETRY_INITIAL_DELAY_MS = 250;
export const CONTROL_PLANE_RETRY_MAX_DELAY_MS = 5_000;
export const CONTROL_PLANE_RETRY_WINDOW_MS = 120_000;

export type ControlPlaneRetryTiming = {
  readonly now: () => number;
  readonly sleep: (
    milliseconds: number,
    signal?: AbortSignal,
  ) => Promise<void>;
  readonly windowMs: number;
};

export function sleepUnlessAborted(
  milliseconds: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const wake = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", wake);
      resolve();
    };
    const timer = setTimeout(wake, milliseconds);
    signal?.addEventListener("abort", wake, { once: true });
  });
}

export async function retryWhileUnavailable<T>(
  call: () => Promise<T>,
  options: ControlPlaneRetryTiming & {
    readonly isUnavailable: (error: unknown) => boolean;
    readonly signal: AbortSignal;
  },
): Promise<T> {
  const startedAt = options.now();
  let delayMs = CONTROL_PLANE_RETRY_INITIAL_DELAY_MS;
  while (true) {
    try {
      return await call();
    } catch (error) {
      const remainingMs = options.windowMs - (options.now() - startedAt);
      if (
        !options.isUnavailable(error) || remainingMs <= 0 ||
        options.signal.aborted
      ) throw error;
      await options.sleep(Math.min(delayMs, remainingMs), options.signal);
      if (options.signal.aborted) throw error;
      delayMs = Math.min(delayMs * 2, CONTROL_PLANE_RETRY_MAX_DELAY_MS);
    }
  }
}
