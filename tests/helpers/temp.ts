import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { removeTreeSync } from "../../scripts/ci/temp-tree.ts";

type TempDirOptions = { prefix?: string; dir?: string };
type TempFileOptions = TempDirOptions & { suffix?: string };

const made = new Set<string>();

function removeMade(): void {
  for (const path of made) {
    try {
      removeTreeSync(path);
    } catch (error) {
      process.stderr.write(`temp cleanup left ${path}: ${error}\n`);
    }
  }
}

process.on("exit", removeMade);

function remember(path: string): string {
  made.add(path);
  return path;
}

function dirStem(options: TempDirOptions): string {
  return join(options.dir ?? tmpdir(), options.prefix ?? "tmp-");
}

function filePath(options: TempFileOptions): string {
  return `${dirStem(options)}${randomBytes(6).toString("hex")}${
    options.suffix ?? ""
  }`;
}

const OWNER_ONLY_NEW_FILE = { flag: "wx", mode: 0o600 } as const;

export async function makeTempDir(
  options: TempDirOptions = {},
): Promise<string> {
  return remember(await mkdtemp(dirStem(options)));
}

export function makeTempDirSync(options: TempDirOptions = {}): string {
  return remember(mkdtempSync(dirStem(options)));
}

export async function makeTempFile(
  options: TempFileOptions = {},
): Promise<string> {
  const path = filePath(options);
  await writeFile(path, "", OWNER_ONLY_NEW_FILE);
  return remember(path);
}

export function makeTempFileSync(options: TempFileOptions = {}): string {
  const path = filePath(options);
  writeFileSync(path, "", OWNER_ONLY_NEW_FILE);
  return remember(path);
}
