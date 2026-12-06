import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_RUNTIME = "node";
const REPOSITORY_ROOT = new URL("../../../../", import.meta.url);
const REPOSITORY_ROOT_PATH = fileURLToPath(REPOSITORY_ROOT);
const RUNTIME_HOOKS = [
  "--import",
  fileURLToPath(new URL("scripts/node-test/register.mjs", REPOSITORY_ROOT)),
];

export type ScriptOptions = {
  readonly env?: Readonly<Record<string, string>>;
};

export function scriptCommand(
  script: string,
  args: readonly string[] = [],
): { readonly command: string; readonly args: readonly string[] } {
  return {
    command: SCRIPT_RUNTIME,
    args: [...RUNTIME_HOOKS, script, ...args],
  };
}

function scriptEnv(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string | undefined> {
  return { ...process.env, BAKERY_ROOT: REPOSITORY_ROOT_PATH, ...extra };
}

export function runScript(
  script: string,
  args: readonly string[] = [],
  options: ScriptOptions = {},
): string {
  const { command, args: argv } = scriptCommand(script, args);
  return execFileSync(command, [...argv], {
    encoding: "utf8",
    env: scriptEnv(options.env),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function spawnServerScript(script: string): ChildProcess {
  const { command, args } = scriptCommand(script);
  return spawn(command, [...args], {
    stdio: ["pipe", "pipe", "inherit"],
    env: scriptEnv(),
  });
}
