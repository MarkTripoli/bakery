import { Buffer } from "node:buffer";
import { appendFile, lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { BootstrapError } from "./errors.ts";
import { LinkStepFailed } from "./link.ts";
import { boundedDownload } from "./download.ts";
import { installRelease, type InstallResult } from "./install.ts";
import {
  downloadReleaseManifest,
  newestPublishedRelease,
  releaseLocation,
} from "./latest-release.ts";
import { type ServerBuild, writeBuildTrust } from "./build-trust.ts";
import { SIGNED_MANIFEST_FILE } from "./worker-start.ts";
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
  trustRoot: readonly TrustedKey[];
  protocol: number;
  stateFormat: number;
}>;

export type InstallFromOriginOptions = Readonly<{
  root: string;
  release: string;
  config: ReleaseConfig;
  fetch: typeof fetch;
  now: Date;
  platform: string;
  arch: string;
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

export const SERVER_BUILD_MANIFEST_PATH = "/v1/worker/build/manifest.json";
export const SERVER_BUILD_FILE_PATH = "/v1/worker/build/bakery-worker";
const MAX_SERVER_MANIFEST_BYTES = 128 * 1024;

export type InstallFromServerOptions = Readonly<{
  root: string;
  server: string;
  build: ServerBuild;
  config: Pick<ReleaseConfig, "protocol" | "stateFormat">;
  fetch: typeof fetch;
  now: Date;
  platform: string;
  arch: string;
  upgrade?: boolean;
}>;

async function downloadServerManifest(
  server: string,
  fetcher: typeof fetch,
): Promise<string | null> {
  let missing = false;
  const watched =
    (async (input: string | URL | Request, init?: RequestInit) => {
      const response = await fetcher(input, init);
      missing = response.status === 404;
      return response;
    }) as typeof fetch;
  const chunks: Uint8Array[] = [];
  try {
    for await (
      const chunk of boundedDownload({
        origin: server,
        path: SERVER_BUILD_MANIFEST_PATH,
        expectedBytes: MAX_SERVER_MANIFEST_BYTES,
        atMost: true,
        fetch: watched,
        maxRedirects: 0,
      })()
    ) chunks.push(chunk);
  } catch (error) {
    if (missing) return null;
    throw error;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
  } catch {
    throw new BootstrapError("MANIFEST_MALFORMED");
  }
}

export async function installFromServerBuild(
  options: InstallFromServerOptions,
): Promise<InstallResult | null> {
  const target = detectTarget(options.platform, options.arch);
  if (target === null) throw new BootstrapError("MANIFEST_TARGET_UNSUPPORTED");
  const text = await downloadServerManifest(options.server, options.fetch);
  if (text === null) return null;
  const trustRoot = [{
    keyId: options.build.keyId,
    publicKey: options.build.publicKey,
  }];
  const manifest = verifySignedManifest(text, {
    trustRoot,
    release: options.build.version,
    target,
    now: options.now,
    protocol: options.config.protocol,
    stateFormat: options.config.stateFormat,
  });
  const result = await installRelease({
    root: options.root,
    manifest,
    download: boundedDownload({
      origin: options.server,
      path: SERVER_BUILD_FILE_PATH,
      expectedBytes: manifest.size,
      fetch: options.fetch,
      maxRedirects: 0,
    }),
    now: options.now,
    upgrade: options.upgrade,
  });
  await writeFile(
    join(dirname(result.binaryPath), SIGNED_MANIFEST_FILE),
    text,
    { mode: 0o644 },
  );
  await writeBuildTrust(options.root, {
    serverOrigin: options.server,
    keyId: options.build.keyId,
    publicKey: options.build.publicKey,
  });
  return result;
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
    server?: string;
    build?: ServerBuild | null;
  }>,
): Promise<string | null> {
  if (await isActivated(options.root)) return null;
  const log = join(options.root, "install.log");
  if (
    options.host !== undefined && options.server !== undefined &&
    options.build !== undefined && options.build !== null
  ) {
    try {
      const built = await installFromServerBuild({
        root: options.root,
        server: options.server,
        build: options.build,
        config: options.host.config,
        fetch: options.fetch,
        now: options.now,
        platform: options.host.platform,
        arch: options.host.arch,
      });
      if (built !== null) return built.release;
    } catch (error) {
      if (!(error instanceof BootstrapError)) throw error;
      await mkdir(options.root, { recursive: true, mode: 0o755 });
      await appendFile(log, `${error.code}: ${error.message}\n`, {
        mode: 0o600,
      });
      throw new LinkStepFailed(error.message, log);
    }
  }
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
