import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import { accessSync, constants as fileAccess, statSync } from "node:fs";
import { constants } from "node:os";
import { delimiter, join, resolve as resolvePath } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

export type StdioMode = "piped" | "inherit" | "null";

export type CommandOptions = Readonly<{
  args?: readonly string[];
  cwd?: string | URL;
  env?: Readonly<Record<string, string>>;
  clearEnv?: boolean;
  stdin?: StdioMode;
  stdout?: StdioMode;
  stderr?: StdioMode;
  signal?: AbortSignal;
  uid?: number;
  gid?: number;
  detached?: boolean;
  inheritDescriptor?: number;
}>;

export type CommandStatus = Readonly<{
  success: boolean;
  code: number;
  signal: NodeJS.Signals | null;
}>;

export type CommandOutput =
  & CommandStatus
  & Readonly<{
    stdout: Uint8Array;
    stderr: Uint8Array;
  }>;

export type SpawnedChild = Readonly<{
  pid: number;
  stdin: WritableStream<Uint8Array>;
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  status: Promise<CommandStatus>;
  output(): Promise<CommandOutput>;
  kill(signal?: NodeJS.Signals | number): void;
  ref(): void;
  unref(): void;
  [Symbol.asyncDispose](): Promise<void>;
}>;

export class ProcessError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProcessError";
    this.code = code;
  }
}

function stdioOf(mode: StdioMode): "pipe" | "inherit" | "ignore" {
  if (mode === "piped") return "pipe";
  return mode === "inherit" ? "inherit" : "ignore";
}

function environmentOf(
  options: CommandOptions,
): NodeJS.ProcessEnv | undefined {
  if (!options.clearEnv && options.env === undefined) return undefined;
  const base = options.clearEnv ? {} : { ...process.env };
  return { ...base, ...(options.env ?? {}) };
}

export function statusOf(
  code: number | null,
  signal: NodeJS.Signals | null,
): CommandStatus {
  if (signal !== null) {
    const number = constants.signals[signal] ?? 0;
    return { success: false, code: 128 + number, signal };
  }
  const exit = code ?? 1;
  return { success: exit === 0, code: exit, signal: null };
}

function closedReadable(): ReadableStream<Uint8Array> {
  return new ReadableStream({ start: (controller) => controller.close() });
}

function unavailableWritable(): WritableStream<Uint8Array> {
  return new WritableStream({
    write: () => {
      throw new ProcessError("ERR_STREAM_UNAVAILABLE", "stdin is not piped");
    },
  });
}

function readableOf(
  stream: Readable | null,
): ReadableStream<Uint8Array> {
  if (stream === null) return closedReadable();
  let open = true;
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      stream.on("data", (chunk: Buffer) => {
        if (!open) return;
        controller.enqueue(
          new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
        );
        if ((controller.desiredSize ?? 1) <= 0) stream.pause();
      });
      stream.once("end", () => {
        if (!open) return;
        open = false;
        controller.close();
      });
      stream.once("error", (error) => {
        if (!open) return;
        open = false;
        controller.error(error);
      });
    },
    pull: () => {
      stream.resume();
    },
    cancel: () => {
      open = false;
      stream.on("error", () => undefined);
      stream.destroy();
    },
  });
}

export async function collected(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

function pathOf(location: string | URL): string {
  return location instanceof URL ? fileURLToPath(location) : location;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, fileAccess.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function candidatesOf(
  program: string,
  searchPath: string,
  cwd: string | undefined,
): string[] {
  if (program.includes("/")) {
    return [resolvePath(cwd ?? process.cwd(), program)];
  }
  return searchPath.split(delimiter).filter((directory) => directory !== "")
    .map((directory) => join(directory, program));
}

function spawnFailureCode(
  program: string,
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv | undefined,
): string {
  if (cwd !== undefined && !isDirectory(cwd)) return "ENOENT";
  const candidates = candidatesOf(
    program,
    (environment ?? process.env).PATH ?? "",
    cwd,
  );
  const present = candidates.filter((candidate) => {
    try {
      statSync(candidate);
      return true;
    } catch {
      return false;
    }
  });
  if (present.length === 0) return "ENOENT";
  return present.some(isExecutableFile) ? "SPAWN_FAILED" : "EACCES";
}

function started(
  program: string | URL,
  options: CommandOptions,
  defaults: Readonly<Record<"stdin" | "stdout" | "stderr", StdioMode>>,
): SpawnedChild {
  const stdin = options.stdin ?? defaults.stdin;
  const stdout = options.stdout ?? defaults.stdout;
  const stderr = options.stderr ?? defaults.stderr;
  const file = pathOf(program);
  const cwd = options.cwd === undefined ? undefined : pathOf(options.cwd);
  const env = environmentOf(options);
  const child: ChildProcess = nodeSpawn(
    file,
    [...(options.args ?? [])],
    {
      cwd,
      env,
      stdio: [
        stdioOf(stdin),
        stdioOf(stdout),
        stdioOf(stderr),
        ...(options.inheritDescriptor === undefined
          ? []
          : [options.inheritDescriptor]),
      ],
      uid: options.uid,
      gid: options.gid,
      detached: options.detached ?? false,
      windowsHide: true,
    },
  );
  const abort = () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  };
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  const status = new Promise<CommandStatus>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (child.pid === undefined) reject(error);
    });
    child.once("exit", (code, signal) => {
      options.signal?.removeEventListener("abort", abort);
      resolve(statusOf(code, signal));
    });
  });
  if (child.pid === undefined) {
    status.catch(() => undefined);
    throw new ProcessError(
      spawnFailureCode(file, cwd, env),
      `cannot start ${file}`,
    );
  }
  const stdoutStream = readableOf(child.stdout);
  const stderrStream = readableOf(child.stderr);
  const stdinStream = child.stdin === null
    ? unavailableWritable()
    : Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>;
  return {
    pid: child.pid,
    stdin: stdinStream,
    stdout: stdoutStream,
    stderr: stderrStream,
    status,
    output: async () => {
      const [out, err, result] = await Promise.all([
        stdout === "piped" ? collected(stdoutStream) : new Uint8Array(),
        stderr === "piped" ? collected(stderrStream) : new Uint8Array(),
        status,
      ]);
      return { ...result, stdout: out, stderr: err };
    },
    kill: (signal = "SIGTERM") => {
      child.kill(signal);
    },
    ref: () => child.ref(),
    unref: () => child.unref(),
    [Symbol.asyncDispose]: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
      }
      await status.catch(() => undefined);
    },
  };
}

export class Command {
  readonly #program: string | URL;
  readonly #options: CommandOptions;

  constructor(program: string | URL, options: CommandOptions = {}) {
    this.#program = program;
    this.#options = options;
  }

  spawn(): SpawnedChild {
    return started(this.#program, this.#options, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
  }

  async output(): Promise<CommandOutput> {
    const child = started(this.#program, this.#options, {
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    });
    return await child.output();
  }
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? (error as { code: unknown }).code
    : undefined;
}

export const isNotFound = (error: unknown): boolean =>
  errorCode(error) === "ENOENT";

export const isAlreadyExists = (error: unknown): boolean =>
  errorCode(error) === "EEXIST";

export const isPermissionDenied = (error: unknown): boolean => {
  const code = errorCode(error);
  const name = error instanceof Error ? error.name : undefined;
  return code === "EACCES" || code === "EPERM" ||
    code === "ERR_ACCESS_DENIED" || name === "NotCapable" ||
    name === "PermissionDenied";
};

export const isNotSupported = (error: unknown): boolean => {
  const code = errorCode(error);
  return code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "ENOSYS";
};
