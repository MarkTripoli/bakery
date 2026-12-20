import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Evidence stills of a change to visible UI: the pictures the still-producing
 * specs write into BAKERY_STILLS_DIR (see apps/web/tests/helpers/stills.ts) and
 * the worker reads back after the run.
 */

export const STILLS_ENVIRONMENT_NAME = "BAKERY_STILLS_DIR";
/** Where in the worktree a run's stills are written; `artifacts/` is ignored. */
export const STILLS_DIRECTORY = "artifacts/ui-baseline/stills";
export const STILL_FILE_LIMIT = 64;
export const STILL_BYTES_LIMIT = 5 * 1024 * 1024;

/** The viewports the evidence stills are taken at. */
export const STILL_VIEWPORTS = Object.freeze({
  desktop: Object.freeze({ width: 1440, height: 900 }),
  phone: Object.freeze({ width: 390, height: 844 }),
});

const VISIBLE_UI_PATH = /^apps\/web\/src\/.+/;
const NON_VISIBLE_UI_PATH =
  /(?:^|\/)(?:[^/]+\.(?:test|spec|stories)\.[cm]?[jt]sx?|__tests__\/.*)$/;
const STILL_FILE =
  /^([A-Za-z0-9][A-Za-z0-9._-]*)-(desktop|phone)-(light|dark)(-scrolled)?\.png$/;

/**
 * True when a changed path can alter what a person sees: anything under
 * `apps/web/src` that is not a test, story or type-only declaration file.
 */
export function changesVisibleUi(paths: readonly string[]): boolean {
  return paths.some((path) =>
    VISIBLE_UI_PATH.test(path) && !path.split("/").includes("..") &&
    !NON_VISIBLE_UI_PATH.test(path) && !path.endsWith(".d.ts")
  );
}

export type StillFile = {
  readonly file: string;
  readonly name: string;
  readonly viewport: keyof typeof STILL_VIEWPORTS;
  readonly scheme: "light" | "dark";
  readonly sha256: string;
  readonly bytes: number;
};

export function stillsDirectoryOf(worktree: string): string {
  return join(worktree, STILLS_DIRECTORY);
}

/** Empties and recreates the directory so only this run's stills are in it. */
export async function prepareStillsDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
}

/** Lists the PNGs the specs wrote, sorted by file name, with their digests. */
export async function collectStills(
  directory: string,
): Promise<readonly StillFile[]> {
  const entries = await readdir(directory).catch(() => [] as string[]);
  const found: StillFile[] = [];
  for (const file of entries.sort()) {
    const match = STILL_FILE.exec(file);
    if (match === null || found.length >= STILL_FILE_LIMIT) continue;
    const content = await readFile(join(directory, file));
    if (content.byteLength === 0 || content.byteLength > STILL_BYTES_LIMIT) {
      continue;
    }
    found.push({
      file,
      name: match[1]!,
      viewport: match[2] as StillFile["viewport"],
      scheme: match[3] as StillFile["scheme"],
      sha256: createHash("sha256").update(content).digest("hex"),
      bytes: content.byteLength,
    });
  }
  return found;
}

/** True when every viewport and colour scheme has at least one still. */
export function stillsCoverAllFour(stills: readonly StillFile[]): boolean {
  return (["desktop", "phone"] as const).every((viewport) =>
    (["light", "dark"] as const).every((scheme) =>
      stills.some((still) =>
        still.viewport === viewport && still.scheme === scheme
      )
    )
  );
}

export function stillsReport(
  headSha: string,
  stills: readonly StillFile[],
): string {
  if (stills.length === 0) {
    return `[bakery] the change touches visible UI but no still was captured at ${headSha}.\n`;
  }
  return `[bakery] captured ${stills.length} stills at ${headSha}${
    stillsCoverAllFour(stills)
      ? ""
      : " (not all of desktop and phone, light and dark)"
  }:\n${
    stills.map((still) => `  ${still.file} sha256:${still.sha256}\n`).join("")
  }`;
}
