import { Buffer } from "node:buffer";
import type { ReleaseConfig } from "./bootstrap.ts";
import { BootstrapError } from "./errors.ts";
import { isExactRelease, isRepository } from "./manifest.ts";

const RELEASE_API_ORIGIN = "https://api.github.com";
const MAX_LIST_BYTES = 4 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;

type Listed = Readonly<{ release: string; prerelease: boolean }>;

function installable(entry: unknown): Listed[] {
  const { tag_name: tag, draft, prerelease, assets } = (entry ?? {}) as Record<
    string,
    unknown
  >;
  if (
    typeof tag !== "string" || !tag.startsWith("v") || draft !== false ||
    typeof prerelease !== "boolean" || !Array.isArray(assets) ||
    !assets.some((asset) => asset?.name === "manifest.json")
  ) return [];
  const release = tag.slice(1);
  return isExactRelease(release) ? [{ release, prerelease }] : [];
}

function compareIdentifiers(left: string, right: string): number {
  const numeric = /^\d+$/;
  if (numeric.test(left) && numeric.test(right)) {
    return Number(left) - Number(right);
  }
  if (numeric.test(left) !== numeric.test(right)) {
    return numeric.test(left) ? -1 : 1;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareLists(left: string[], right: string[]): number {
  for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
    const order = compareIdentifiers(left[at]!, right[at]!);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

export function compareReleases(left: string, right: string): number {
  const parts = (release: string) => {
    const dash = release.indexOf("-");
    return dash === -1 ? { core: release.split("."), pre: [] } : {
      core: release.slice(0, dash).split("."),
      pre: release.slice(dash + 1).split("."),
    };
  };
  const a = parts(left);
  const b = parts(right);
  const core = compareLists(a.core, b.core);
  if (core !== 0) return core;
  if (a.pre.length === 0 || b.pre.length === 0) {
    return b.pre.length - a.pre.length;
  }
  return compareLists(a.pre, b.pre);
}

async function readList(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength;
    if (total > MAX_LIST_BYTES) throw new RangeError("release list too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function newestPublishedRelease(
  origin: ReleaseConfig["origin"],
  fetcher: typeof fetch,
  timeoutMs: number = LIST_TIMEOUT_MS,
): Promise<string | null> {
  if (typeof origin === "string" || !isRepository(origin.repository)) {
    throw new BootstrapError("DOWNLOAD_ORIGIN_INVALID");
  }
  let entries: unknown;
  try {
    const response = await fetcher(
      `${RELEASE_API_ORIGIN}/repos/${origin.repository}/releases?per_page=100`,
      {
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "bakery-worker",
        },
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`release list answered ${response.status}`);
    }
    entries = await readList(response);
    if (!Array.isArray(entries)) throw new TypeError("not a release list");
  } catch (error) {
    throw new BootstrapError("RELEASE_LIST_UNAVAILABLE", { cause: error });
  }
  const listed = (entries as unknown[]).flatMap(installable);
  const full = listed.filter((entry) => !entry.prerelease);
  const newest = (full.length > 0 ? full : listed)
    .map((entry) => entry.release)
    .sort(compareReleases)
    .at(-1);
  return newest ?? null;
}
