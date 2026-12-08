import { BootstrapError } from "./errors.ts";
import { boundedDownload, GITHUB_ORIGIN } from "./download.ts";
import { installRelease, type InstallResult } from "./install.ts";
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
  origin: string | GitHubReleases;
  /** Public keys the bootstrap trusts; a manifest signed by any other is refused. */
  trustRoot: readonly TrustedKey[];
  /** The worker protocol version this bootstrap pairs for. */
  protocol: number;
  /** The state format this bootstrap writes. */
  stateFormat: number;
}>;

/** More than any real manifest needs; the verifier's own envelope limit is the same. */
const MAX_MANIFEST_BYTES = 128 * 1024;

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

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

function releaseLocation(
  origin: ReleaseConfig["origin"],
  release: string,
): Readonly<{ origin: string; base: string }> {
  if (typeof origin === "string") {
    return { origin, base: `/releases/${release}` };
  }
  if (
    origin.kind !== "github-releases" || !REPOSITORY.test(origin.repository) ||
    origin.repository.includes("..")
  ) throw new BootstrapError("DOWNLOAD_ORIGIN_INVALID");
  return {
    origin: GITHUB_ORIGIN,
    base: `/${origin.repository}/releases/download/v${release}`,
  };
}

async function readAll(
  stream: AsyncIterable<Uint8Array>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    chunks.push(chunk);
  }
  const whole = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return whole;
}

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

  const bytes = await readAll(
    boundedDownload({
      origin,
      path: `${base}/manifest.json`,
      expectedBytes: MAX_MANIFEST_BYTES,
      atMost: true,
      fetch: options.fetch,
    })(),
  );
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new BootstrapError("MANIFEST_MALFORMED");
  }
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
