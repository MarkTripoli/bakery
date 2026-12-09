import { appendFile, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BootstrapError } from "./errors.ts";
import { LinkStepFailed } from "./link.ts";
import { boundedDownload } from "./download.ts";
import { installRelease, type InstallResult } from "./install.ts";
import {
  downloadReleaseManifest,
  newestPublishedRelease,
  releaseLocation,
} from "./latest-release.ts";
import {
  detectTarget,
  isExactRelease,
  type TrustedKey,
  verifySignedManifest,
} from "./manifest.ts";

export type GitHubReleases = Readonly<{
  kind: "github-releases";
  repository: string;
}>;

export type ReleaseConfig = Readonly<{
  release?: string;
  origin: string | GitHubReleases;
  /** Public keys the bootstrap trusts; a manifest signed by any other is refused. */
  trustRoot: readonly TrustedKey[];
  /** The worker protocol version this bootstrap pairs for. */
  protocol: number;
  /** The state format this bootstrap writes. */
  stateFormat: number;
}>;

export type InstallFromOriginOptions = Readonly<{
  root: string;
  /** The exact release the setup command names: never a range or `latest`. */
  release: string;
  config: ReleaseConfig;
  fetch: typeof fetch;
  now: Date;
  /** `process.platform` and `process.arch`, or what the machine reports. */
  platform: string;
  arch: string;
  /** Explicit consent to replace a different installed release. */
  upgrade?: boolean;
}>;

export async function installFromOrigin(
  options: InstallFromOriginOptions,
): Promise<InstallResult> {
  if (!isExactRelease(options.release)) {
    throw new BootstrapError("RELEASE_NOT_EXACT");
  }
  const target = detectTarget(options.platform, options.arch);
  if (target === null) throw new BootstrapError("MANIFEST_TARGET_UNSUPPORTED");
  const { origin, base } = releaseLocation(
    options.config.origin,
    options.release,
  );

  const text = await downloadReleaseManifest({
    origin: options.config.origin,
    release: options.release,
    fetch: options.fetch,
  });
  const manifest = verifySignedManifest(text, {
    trustRoot: options.config.trustRoot,
    release: options.release,
    target,
    now: options.now,
    protocol: options.config.protocol,
    stateFormat: options.config.stateFormat,
  });
  return await installRelease({
    root: options.root,
    manifest,
    download: boundedDownload({
      origin,
      path: `${base}/${manifest.file}`,
      expectedBytes: manifest.size,
      fetch: options.fetch,
    }),
    now: options.now,
    upgrade: options.upgrade,
  });
}

export type ReleaseHost = Readonly<{
  config: ReleaseConfig;
  platform: string;
  arch: string;
}>;

async function isActivated(root: string): Promise<boolean> {
  try {
    return (await lstat(join(root, "current"))).isSymbolicLink();
  } catch {
    return false;
  }
}

export async function installForLink(
  options: Readonly<{
    root: string;
    host: ReleaseHost | undefined;
    fetch: typeof fetch;
    now: Date;
  }>,
): Promise<string | null> {
  if (await isActivated(options.root)) return null;
  const log = join(options.root, "install.log");
  if (options.host === undefined) {
    throw new LinkStepFailed(
      "The worker is not installed: this build has no release to install from.",
      log,
    );
  }
  try {
    const release = options.host.config.release ??
      await newestPublishedRelease(options.host.config.origin, options.fetch);
    if (release === null) throw new BootstrapError("RELEASE_NONE_PUBLISHED");
    await installFromOrigin({
      ...options.host,
      root: options.root,
      release,
      fetch: options.fetch,
      now: options.now,
    });
    return release;
  } catch (error) {
    if (!(error instanceof BootstrapError)) throw error;
    await mkdir(options.root, { recursive: true, mode: 0o755 });
    await appendFile(log, `${error.code}: ${error.message}\n`, { mode: 0o600 });
    throw new LinkStepFailed(error.message, log);
  }
}
