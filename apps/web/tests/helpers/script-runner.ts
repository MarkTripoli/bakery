import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_RUNTIME = "deno";
const SEED_PERMISSIONS = ["--allow-env", "--allow-net", "--allow-read"];
const REPOSITORY_ROOT = new URL("../../../../", import.meta.url);

export type ScriptOptions = {
  readonly env?: Readonly<Record<string, string>>;
  readonly hostname?: boolean;
};

export function scriptCommand(
  script: string,
  args: readonly string[] = [],
  options: Pick<ScriptOptions, "hostname"> = {},
): { readonly command: string; readonly args: readonly string[] } {
  return {
    command: SCRIPT_RUNTIME,
    args: [
      "run",
      ...SEED_PERMISSIONS,
      ...(options.hostname ? ["--allow-sys=hostname"] : []),
      script,
      ...args,
    ],
  };
}

export function runScript(
  script: string,
  args: readonly string[] = [],
  options: ScriptOptions = {},
): string {
  const { command, args: argv } = scriptCommand(script, args, options);
  return execFileSync(command, [...argv], {
    encoding: "utf8",
    env: { ...process.env, ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function spawnServerScript(script: string): ChildProcess {
  return spawn(SCRIPT_RUNTIME, [
    "run",
    "--allow-all",
    "--config",
    fileURLToPath(new URL("deno.json", REPOSITORY_ROOT)),
    script,
  ], { stdio: ["pipe", "pipe", "inherit"], env: process.env });
}
