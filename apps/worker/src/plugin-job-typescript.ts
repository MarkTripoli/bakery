import { readFileSync } from "node:fs";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const TYPE_STRIPPER = fileURLToPath(
  new URL("./plugin-job-strip-types.mjs", import.meta.url),
);

const LOADER = readFileSync(
  new URL("./plugin-job-load-typescript.mjs", import.meta.url),
  "utf8",
);

export function loadingStrippedTypeScript(
  command: readonly string[],
): readonly string[] {
  const [program, ...rest] = command;
  const loader = `data:text/javascript,${encodeURIComponent(LOADER)}`;
  return [program, "--import", loader, ...rest];
}

export async function holdsTypeScript(codeDir: string): Promise<boolean> {
  const paths = await readdir(codeDir, { recursive: true });
  return paths.some((path) => /\.[cm]?ts$/.test(path));
}

export async function copyStrippedBy(
  codeDir: string,
  strip: (copy: string) => Promise<void>,
): Promise<string> {
  const copy = await mkdtemp(join(dirname(codeDir), "plugin-job-js-"));
  try {
    await cp(codeDir, copy, { recursive: true, verbatimSymlinks: true });
    await strip(copy);
    return copy;
  } catch (error) {
    await rm(copy, { recursive: true, force: true });
    throw error;
  }
}
