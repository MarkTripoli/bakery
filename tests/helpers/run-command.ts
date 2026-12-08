import { spawn } from "node:child_process";
import { once } from "node:events";
import process from "node:process";
import { buffer } from "node:stream/consumers";

export async function runCommand(
  command: string | URL,
  options: {
    readonly args?: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly clearEnv?: boolean;
    readonly cwd?: string | URL;
    readonly stdin?: "null";
    readonly stdout?: "piped" | "null";
    readonly stderr?: "piped" | "null";
  } = {},
): Promise<
  { code: number; success: boolean; stdout: Uint8Array; stderr: Uint8Array }
> {
  const child = spawn(
    command instanceof URL ? command.pathname : command,
    [...options.args ?? []],
    {
      cwd: options.cwd,
      env: options.clearEnv
        ? { ...options.env }
        : { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const [stdout, stderr, [code]] = await Promise.all([
    buffer(child.stdout),
    buffer(child.stderr),
    once(child, "close"),
  ]);
  return {
    code: code ?? 1,
    success: code === 0,
    stdout: new Uint8Array(stdout),
    stderr: new Uint8Array(stderr),
  };
}
