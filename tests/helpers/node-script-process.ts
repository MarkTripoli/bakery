import { type ChildProcess, spawn } from "node:child_process";
import process from "node:process";
import { nodeScriptArgs } from "./node-child.ts";

export type NodeScriptProcess = {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
};

export function spawnNodeScript(
  script: string,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly stdin?: boolean;
  } = {},
): NodeScriptProcess {
  const child = spawn(process.execPath, [...nodeScriptArgs(), script], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: [options.stdin ? "pipe" : "ignore", "pipe", "inherit"],
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once("close", (code) => resolve(code))
  );
  return { child, exited };
}

export async function waitForStdout(
  running: NodeScriptProcess,
  pattern: RegExp,
  timeoutMs: number,
): Promise<RegExpExecArray> {
  const stdout = running.child.stdout!;
  let buffer = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onData: ((chunk: Buffer) => void) | undefined;
  let onEnd: (() => void) | undefined;
  try {
    return await new Promise<RegExpExecArray>((resolve, reject) => {
      onData = (chunk: Buffer) => {
        buffer += String(chunk);
        const match = pattern.exec(buffer);
        if (match) resolve(match);
      };
      onEnd = () => reject(new Error("NODE_SCRIPT_EXITED"));
      timer = setTimeout(
        () => reject(new Error("NODE_SCRIPT_TIMEOUT")),
        timeoutMs,
      );
      stdout.on("data", onData);
      stdout.once("end", onEnd);
      stdout.once("close", onEnd);
    });
  } finally {
    clearTimeout(timer);
    if (onData) stdout.off("data", onData);
    if (onEnd) {
      stdout.off("end", onEnd);
      stdout.off("close", onEnd);
    }
    stdout.resume();
  }
}
