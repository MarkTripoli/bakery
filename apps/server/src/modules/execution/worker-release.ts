import { newestPublishedRelease } from "../../../../../packages/worker-bootstrap/src/latest-release.ts";
import { RELEASE_CONFIG } from "../../../../../packages/worker-bootstrap/src/release-config.ts";

const ANSWER_TTL_MS = 5 * 60_000;
const RETRY_TTL_MS = 30_000;
const LOOKUP_TIMEOUT_MS = 4_000;

export type WorkerReleaseStatus =
  | Readonly<{ workerReleaseState: "published"; workerRelease: string }>
  | Readonly<{
    workerReleaseState: "none" | "unchecked";
    workerRelease: null;
  }>;

export type WorkerReleaseLookup = () => Promise<WorkerReleaseStatus>;

export const uncheckedWorkerRelease: WorkerReleaseLookup = () =>
  Promise.resolve({ workerReleaseState: "unchecked", workerRelease: null });

export function readWorkerRelease(
  options: Readonly<{ workerReleases?: WorkerReleaseLookup }>,
): Promise<WorkerReleaseStatus> {
  return (options.workerReleases ?? uncheckedWorkerRelease)();
}

export function createWorkerReleaseLookup(
  fetcher: typeof fetch,
  now: () => number = Date.now,
): WorkerReleaseLookup {
  let answered: WorkerReleaseStatus | undefined;
  let freshUntil = 0;
  let pending: Promise<WorkerReleaseStatus> | undefined;
  const ask = async (): Promise<WorkerReleaseStatus> => {
    try {
      if (RELEASE_CONFIG === undefined) return await uncheckedWorkerRelease();
      const release = await newestPublishedRelease(
        RELEASE_CONFIG.origin,
        fetcher,
        LOOKUP_TIMEOUT_MS,
      );
      answered = release === null
        ? { workerReleaseState: "none", workerRelease: null }
        : { workerReleaseState: "published", workerRelease: release };
      freshUntil = now() + ANSWER_TTL_MS;
      return answered;
    } catch {
      freshUntil = now() + RETRY_TTL_MS;
      answered ??= await uncheckedWorkerRelease();
      return answered;
    }
  };
  return () => {
    if (answered !== undefined && now() < freshUntil) {
      return Promise.resolve(answered);
    }
    pending ??= ask().finally(() => pending = undefined);
    return pending;
  };
}
