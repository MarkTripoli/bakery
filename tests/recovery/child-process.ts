import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";

export type ExitStatus = {
  success: boolean;
  code: number;
  signal: NodeJS.Signals | null;
};

export function toExitStatus(
  code: number | null,
  signal: NodeJS.Signals | null,
): ExitStatus {
  const exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1);
  return { success: exitCode === 0, code: exitCode, signal };
}

export function childStatus(child: ChildProcess): Promise<ExitStatus> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(toExitStatus(child.exitCode, child.signalCode));
  }
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(toExitStatus(code, signal)));
  });
}

export type CommandOutput = ExitStatus & { stdout: Buffer; stderr: Buffer };

export function commandOutput(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    stderr?: "pipe" | "inherit";
    signal?: AbortSignal;
  } = {},
): Promise<CommandOutput> {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    signal: options.signal,
    stdio: ["inherit", "pipe", options.stderr ?? "pipe"],
  });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) =>
      resolve({
        ...toExitStatus(code, signal),
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      }));
  });
}
