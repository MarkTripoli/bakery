import { spawnSync } from "node:child_process";
import { resolveOnPath } from "../node-test/spawn-allow.mjs";

export function installedDenoCacheDirectory(
  searchPath: string,
): string | undefined {
  const deno = resolveOnPath("deno", searchPath);
  if (deno === undefined) return undefined;
  const info = spawnSync(deno, ["info", "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (info.status !== 0) return undefined;
  const directory: unknown = JSON.parse(info.stdout).denoDir;
  return typeof directory === "string" ? directory : undefined;
}
