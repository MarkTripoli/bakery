import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import type { Readable } from "node:stream";

export type CommandResult = Readonly<{
  success: boolean;
  code: number | null;
  signal: string | null;
  stdout: Buffer;
  stderr: Buffer;
}>;

export type CommandOptions = Readonly<{
  env?: Record<string, string>;
  cwd?: string | URL;
  stderr?: "pipe" | "inherit";
  input?: Uint8Array;
  timeoutMs?: number;
}>;

export function runCommand(
  command: string,
  args: readonly string[],
  options: CommandOptions = {},
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      env: options.env,
      cwd: options.cwd,
      timeout: options.timeoutMs,
      killSignal: "SIGKILL",
      stdio: [
        options.input === undefined ? "ignore" : "pipe",
        "pipe",
        options.stderr ?? "pipe",
      ],
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolve({
        success: code === 0 && signal === null,
        code,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      }));
  });
}

export type StreamedProcess = Readonly<{
  stdout: Readable;
  status: Promise<{ readonly success: boolean }>;
  kill: (signal?: NodeJS.Signals) => void;
}>;

export function spawnStreaming(
  command: string,
  args: readonly string[],
  options: Readonly<{ cwd?: string }> = {},
): StreamedProcess {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (!child.stdout) throw new Error(`${command}: stdout is not piped`);
  const status = new Promise<{ readonly success: boolean }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on(
        "close",
        (code, signal) => resolve({ success: code === 0 && signal === null }),
      );
    },
  );
  status.catch(() => undefined);
  return {
    stdout: child.stdout,
    status,
    kill: (signal) => {
      if (!child.kill(signal)) {
        throw new Error(`${command}: process already exited`);
      }
    },
  };
}
