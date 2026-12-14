import { constants } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runCommand } from "../../scripts/ci/run-command.ts";

export async function commandOutput(
  command: string | URL,
  options: {
    readonly args?: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
    readonly clearEnv?: boolean;
    readonly cwd?: string | URL;
    readonly input?: Uint8Array | string;
    readonly timeoutMs?: number;
  } = {},
): Promise<
  { code: number; success: boolean; stdout: Uint8Array; stderr: Uint8Array }
> {
  const { success, code, signal, stdout, stderr } = await runCommand(
    command instanceof URL ? fileURLToPath(command) : command,
    options.args ?? [],
    {
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      input: typeof options.input === "string"
        ? new TextEncoder().encode(options.input)
        : options.input,
      env: {
        ...options.clearEnv ? {} : process.env as Record<string, string>,
        ...options.env,
      },
    },
  );
  return {
    code: code ??
      128 + constants.signals[signal as keyof typeof constants.signals],
    success,
    stdout: new Uint8Array(stdout),
    stderr: new Uint8Array(stderr),
  };
}
