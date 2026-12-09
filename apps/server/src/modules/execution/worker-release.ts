import type { ReleaseConfig } from "../../../../../packages/worker-bootstrap/src/bootstrap.ts";
import {
  downloadReleaseManifest,
  newestPublishedRelease,
} from "../../../../../packages/worker-bootstrap/src/latest-release.ts";
import {
  SUPPORTED_TARGETS,
  verifySignedManifest,
} from "../../../../../packages/worker-bootstrap/src/manifest.ts";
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

const uncheckedWorkerRelease: WorkerReleaseLookup = () =>
  Promise.resolve({ workerReleaseState: "unchecked", workerRelease: null });

export function readWorkerRelease(
  options: Readonly<{ workerReleases?: WorkerReleaseLookup }>,
): Promise<WorkerReleaseStatus> {
  return (options.workerReleases ?? uncheckedWorkerRelease)();
}

const noWorkerRelease: WorkerReleaseStatus = {
  workerReleaseState: "none",
  workerRelease: null,
};

function verifies(
  manifest: string,
  release: string,
  config: ReleaseConfig,
  now: Date,
): boolean {
  return SUPPORTED_TARGETS.some((target) => {
    try {
      verifySignedManifest(manifest, { ...config, release, target, now });
      return true;
    } catch {
      return false;
    }
  });
}

async function newestInstallable(
  config: ReleaseConfig,
  fetcher: typeof fetch,
  now: Date,
): Promise<WorkerReleaseStatus> {
  const release = await newestPublishedRelease(
    config.origin,
    fetcher,
    LOOKUP_TIMEOUT_MS,
  );
  if (release === null) return noWorkerRelease;
  const manifest = await downloadReleaseManifest({
    origin: config.origin,
    release,
    fetch: fetcher,
    timeoutMs: LOOKUP_TIMEOUT_MS,
  });
  return verifies(manifest, release, config, now)
    ? { workerReleaseState: "published", workerRelease: release }
    : noWorkerRelease;
}

export function createWorkerReleaseLookup(
  fetcher: typeof fetch,
  now: () => number = Date.now,
  config: ReleaseConfig | undefined = RELEASE_CONFIG,
): WorkerReleaseLookup {
  let answered: WorkerReleaseStatus | undefined;
  let freshUntil = 0;
  let pending: Promise<WorkerReleaseStatus> | undefined;
  const ask = async (): Promise<WorkerReleaseStatus> => {
    try {
      if (config === undefined) return await uncheckedWorkerRelease();
      answered = await newestInstallable(config, fetcher, new Date(now()));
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
