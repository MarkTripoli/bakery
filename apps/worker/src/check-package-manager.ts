import { mkdir, realpath, rm, stat, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";

const COREPACK_SHIMS = Object.freeze([
  { name: "pnpm", script: "pnpm.js" },
  { name: "pnpx", script: "pnpx.js" },
]);

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() ?? false;
}

async function corepackDistDirectory(
  nodePath: string,
): Promise<string | undefined> {
  const besideNode = await realpath(join(dirname(nodePath), "corepack")).catch(
    () => undefined,
  );
  const candidates = [
    ...(besideNode ? [dirname(besideNode)] : []),
    join(dirname(dirname(nodePath)), "lib", "node_modules", "corepack", "dist"),
  ];
  for (const candidate of candidates) {
    if (await isFile(join(candidate, "pnpm.js"))) return candidate;
  }
  return undefined;
}

export async function linkPackageManagerShims(
  binDirectory: string,
  nodePath: string,
): Promise<string | undefined> {
  const dist = await corepackDistDirectory(nodePath);
  if (dist === undefined) return undefined;
  await rm(binDirectory, { recursive: true, force: true });
  await mkdir(binDirectory, { recursive: true, mode: 0o700 });
  for (const shim of COREPACK_SHIMS) {
    const target = join(dist, shim.script);
    if (!await isFile(target)) continue;
    const link = join(binDirectory, shim.name);
    await symlink(target, link);
  }
  return binDirectory;
}

export function pathWithToolBin(
  binDirectory: string | undefined,
  inherited: string | undefined,
): string | undefined {
  if (binDirectory === undefined) return inherited;
  const rest = (inherited ?? "").split(":").filter((entry) =>
    entry !== "" && entry !== binDirectory
  );
  return [...rest, binDirectory].join(":");
}
