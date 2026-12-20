import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

export const STILLS_ENVIRONMENT_NAME = "BAKERY_STILLS_DIR";
export const STILLS_DIRECTORY = "artifacts/ui-baseline/stills";
export const STILL_FILE_LIMIT = 64;
export const STILL_BYTES_LIMIT = 5 * 1024 * 1024;

export const STILL_VIEWPORTS = Object.freeze({
  desktop: Object.freeze({ width: 1440, height: 900 }),
  phone: Object.freeze({ width: 390, height: 844 }),
});

export const STILL_VIEWPORT_ENVIRONMENT_NAMES = Object.freeze({
  desktop: "BAKERY_STILLS_DESKTOP_VIEWPORT",
  phone: "BAKERY_STILLS_PHONE_VIEWPORT",
});

export type StillViewport = Readonly<{ width: number; height: number }>;
export type StillViewports = Readonly<
  Record<keyof typeof STILL_VIEWPORTS, StillViewport>
>;

export type StillsSettings = Readonly<{
  enabled: boolean;
  desktop?: StillViewport;
  phone?: StillViewport;
}>;

export function stillViewportsOf(
  settings: StillsSettings | undefined,
): StillViewports | null {
  if (settings?.enabled === false) return null;
  return {
    desktop: settings?.desktop ?? STILL_VIEWPORTS.desktop,
    phone: settings?.phone ?? STILL_VIEWPORTS.phone,
  };
}

export function stillsEnvironment(
  directory: string,
  viewports: StillViewports,
): Record<string, string> {
  return {
    [STILLS_ENVIRONMENT_NAME]: directory,
    [STILL_VIEWPORT_ENVIRONMENT_NAMES.desktop]:
      `${viewports.desktop.width}x${viewports.desktop.height}`,
    [STILL_VIEWPORT_ENVIRONMENT_NAMES.phone]:
      `${viewports.phone.width}x${viewports.phone.height}`,
  };
}

const VISIBLE_UI_PATH = /^apps\/web\/src\/.+/;
const NON_VISIBLE_UI_PATH =
  /(?:^|\/)(?:[^/]+\.(?:test|spec|stories)\.[cm]?[jt]sx?|__tests__\/.*)$/;
const STILL_FILE =
  /^([A-Za-z0-9][A-Za-z0-9._-]*)-(desktop|phone)-(light|dark)(-scrolled)?\.png$/;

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

export async function prepareStillsDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
}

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
