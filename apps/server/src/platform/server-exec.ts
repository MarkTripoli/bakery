const repositoryRoot = new URL("../../../../", import.meta.url);

export const SERVER_EXEC_BROKER_VARIABLE = "BAKERY_SERVER_EXEC_BROKER";
export const BROKER_REFUSED_EXIT = 64;
export const BROKER_UNREACHABLE_EXIT = 70;

export const SERVER_GIT_LAUNCHER = fileURLToPath(
  new URL("infra/server-exec/git.mjs", repositoryRoot),
);

/** infra/server-exec/dispatch.sh: the dispatcher child of run-dispatch.ts. */
export const SERVER_DISPATCH_LAUNCHER = fileURLToPath(
  new URL("infra/server-exec/dispatch.sh", repositoryRoot),
);

export const SERVER_DRAFT_SYSTEMD_LAUNCHER = fileURLToPath(
  new URL("infra/server-exec/draft-systemd.mjs", repositoryRoot),
);

export async function makeRepositoryCheckDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "bakery-repository-check-"));
  const made = await lstat(directory);
  if (
    !made.isDirectory() || made.uid !== process.getuid?.() ||
    (made.mode & 0o777) !== 0o700
  ) {
    await rm(directory, { recursive: true });
    throw new Error("REPOSITORY_CHECK_DIRECTORY_UNSAFE");
  }
  return directory;
}

export class UnsupportedGitInvocationError extends Error {
  constructor() {
    super("GIT_INVOCATION_UNSUPPORTED");
    this.name = "UnsupportedGitInvocationError";
  }
}

const OBJECT_TYPES = new Set(["blob", "tree", "commit", "tag"]);
const FETCH_CONFIG = [
  "-c",
  "credential.helper=",
  "-c",
  "core.askPass=",
  "-c",
  "http.followRedirects=false",
  "-c",
  "protocol.version=2",
];
const FETCH_FLAGS = ["fetch", "--no-tags", "--depth=1", "--filter=blob:none"];
const FETCH_SNAPSHOT_FLAGS = ["fetch", "--no-tags", "--depth=1", "--"];
const FETCH_BLOBS_FLAGS = [
  "-c",
  "fetch.negotiationAlgorithm=noop",
  "fetch",
  "--no-tags",
  "--no-write-fetch-head",
  "--filter=blob:none",
  "--",
];
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export const MAX_FETCH_BLOB_OBJECTS = 257;
const CURL_RESOLVE = "http.curloptResolve=";
const REMOTE_PREFIX = FETCH_CONFIG.length + 2;
const COMMIT_ID = /^[0-9a-f]{40}$/;
export const BASE_BUNDLE_FILE = "base.bundle";
export const BASE_BUNDLE_BYTES = 268_435_456;
export const BASE_BUNDLE = [
  "bundle",
  "create",
  "--quiet",
  BASE_BUNDLE_FILE,
  "FETCH_HEAD",
];
const LS_TREE = ["ls-tree", "-r", "-z", "--full-tree", "FETCH_HEAD", "--"];

function same(
  args: readonly string[],
  offset: number,
  expected: readonly string[],
): boolean {
  return expected.every((value, index) => args[offset + index] === value);
}

/**
 * The git launcher's argv for one of the server's git invocations against
 * `gitDirectory`. Only the shapes the server's call sites use are accepted;
 * anything else is a programming error, not an input, and throws.
 */
export function gitLauncherArgs(
  gitDirectory: string,
  args: readonly string[],
): string[] {
  const [command, ...rest] = args;
  if (command === "cat-file" && rest.length === 2) {
    const [flag, object] = rest as [string, string];
    if (flag === "-t") return ["cat-file-type", gitDirectory, object];
    if (flag === "-s") return ["cat-file-size", gitDirectory, object];
    if (OBJECT_TYPES.has(flag)) {
      return ["cat-file", gitDirectory, flag, object];
    }
  }
  if (command === "rev-parse") {
    if (rest.length === 1 && rest[0] === "--is-bare-repository") {
      return ["is-bare", gitDirectory];
    }
    if (rest.length === 1 && rest[0] === "--is-shallow-repository") {
      return ["is-shallow", gitDirectory];
    }
    const target =
      rest.length === 3 && same(rest, 0, ["--verify", "--end-of-options"])
        ? rest[2]
        : rest.length === 2 && rest[0] === "--verify"
        ? rest[1]
        : undefined;
    if (target?.endsWith("^{commit}")) {
      return [
        "verify-commit",
        gitDirectory,
        target.slice(0, -"^{commit}".length),
      ];
    }
  }
  if (
    command === "hash-object" && rest.length === 4 && rest[0] === "-t" &&
    OBJECT_TYPES.has(rest[1]!) && same(rest, 2, ["--stdin", "--no-filters"])
  ) {
    return ["hash-object", gitDirectory, rest[1]!];
  }
  if (command === "init" && rest.length === 1 && rest[0] === "--bare") {
    return ["init-bare", gitDirectory];
  }
  if (same(args, 0, BASE_BUNDLE) && args.length === BASE_BUNDLE.length) {
    return ["bundle-base", gitDirectory];
  }
  if (same(args, 0, LS_TREE) && args.length <= LS_TREE.length + 1) {
    return ["ls-tree", gitDirectory, ...args.slice(LS_TREE.length)];
  }
  const pin = remotePin(args);
  if (
    pin !== undefined &&
    same(args, REMOTE_PREFIX, ["ls-remote", "--"]) &&
    args.length === REMOTE_PREFIX + 4
  ) {
    const [url, revision] = args.slice(-2) as [string, string];
    return ["ls-remote", gitDirectory, url, pin, revision];
  }
  if (
    pin !== undefined &&
    same(args, REMOTE_PREFIX, FETCH_FLAGS) &&
    args[REMOTE_PREFIX + FETCH_FLAGS.length] === "--" &&
    args.length === REMOTE_PREFIX + FETCH_FLAGS.length + 3
  ) {
    const [url, revision] = args.slice(-2) as [string, string];
    return ["fetch", gitDirectory, url, pin, revision];
  }
  if (
    pin !== undefined &&
    same(args, REMOTE_PREFIX, FETCH_SNAPSHOT_FLAGS) &&
    args.length === REMOTE_PREFIX + FETCH_SNAPSHOT_FLAGS.length + 2
  ) {
    const [url, revision] = args.slice(-2) as [string, string];
    return COMMIT_ID.test(revision)
      ? ["fetch-base", gitDirectory, url, pin, revision]
      : ["fetch-snapshot", gitDirectory, url, pin, revision];
  }
  if (pin !== undefined && same(args, REMOTE_PREFIX, FETCH_BLOBS_FLAGS)) {
    const [url, ...objects] = args.slice(
      REMOTE_PREFIX + FETCH_BLOBS_FLAGS.length,
    );
    if (
      url !== undefined && objects.length >= 1 &&
      objects.length <= MAX_FETCH_BLOB_OBJECTS &&
      objects.every((object) => OBJECT_ID.test(object))
    ) {
      return ["fetch-blobs", gitDirectory, url, pin, ...objects];
    }
  }
  throw new UnsupportedGitInvocationError();
}

export type RunBranchGitOperation =
  | Readonly<{ kind: "bundle-heads" }>
  | Readonly<{ kind: "fetch-bundle" }>
  | Readonly<{ kind: "ls-remote-auth"; url: string; pin: string; ref: string }>
  | Readonly<{ kind: "fetch-auth"; url: string; pin: string; sha: string }>
  | Readonly<{
    kind: "push-auth";
    url: string;
    pin: string;
    sha: string;
    branch: string;
  }>;

export function runBranchLauncherArgs(
  gitDirectory: string,
  operation: RunBranchGitOperation,
): string[] {
  switch (operation.kind) {
    case "bundle-heads":
      return ["bundle-heads", gitDirectory];
    case "fetch-bundle":
      return ["fetch-bundle", gitDirectory];
    case "ls-remote-auth":
      return [
        "ls-remote-auth",
        gitDirectory,
        operation.url,
        operation.pin,
        operation.ref,
      ];
    case "fetch-auth":
      return [
        "fetch-auth",
        gitDirectory,
        operation.url,
        operation.pin,
        operation.sha,
      ];
    case "push-auth":
      return [
        "push-auth",
        gitDirectory,
        operation.url,
        operation.pin,
        operation.sha,
        operation.branch,
      ];
    default:
      throw new UnsupportedGitInvocationError();
  }
}

function remotePin(args: readonly string[]): string | undefined {
  const setting = args[FETCH_CONFIG.length + 1];
  if (
    !same(args, 0, FETCH_CONFIG) || args[FETCH_CONFIG.length] !== "-c" ||
    setting === undefined || !setting.startsWith(CURL_RESOLVE)
  ) {
    return undefined;
  }
  return setting.slice(CURL_RESOLVE.length);
}

const DRAFT_UNIT =
  /^bakery-draft-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.service$/;

/**
 * The systemd draft launcher's argv for one of draft isolation's systemctl or
 * journalctl calls (argv as written for those tools, `--user` first). Each
 * names one bakery-draft-<uuid>.service unit; only the shapes the draft
 * isolation uses are accepted, anything else throws.
 */
export function systemdLauncherArgs(args: readonly string[]): string[] {
  const unitOf = (value: string | undefined) => {
    const match = DRAFT_UNIT.exec(value ?? "");
    if (!match) throw new UnsupportedSystemdInvocationError();
    return match[1]!;
  };
  const shapes: [string, readonly string[], number][] = [
    ["kill", ["--user", "kill", "--kill-who=all", "--signal=KILL", "UNIT"], 4],
    ["stop", ["--user", "stop", "UNIT"], 2],
    ["reset-failed", ["--user", "reset-failed", "UNIT"], 2],
    [
      "show-boundary",
      [
        "--user",
        "show",
        "UNIT",
        "--property=LoadState",
        "--property=ActiveState",
        "--property=ControlGroup",
        "--property=MainPID",
      ],
      2,
    ],
    [
      "show-private-users",
      ["--user", "show", "UNIT", "--property=PrivateUsers", "--value"],
      2,
    ],
    [
      "status",
      [
        "--user",
        "status",
        "UNIT",
        "--no-pager",
        "--lines=8",
        "--output=short",
        "--full",
      ],
      2,
    ],
    [
      "journal",
      [
        "--user",
        "--unit",
        "UNIT",
        "--no-pager",
        "--lines",
        "20",
        "--output=cat",
      ],
      2,
    ],
  ];
  if (
    args.length === 4 &&
    same(args, 0, ["--user", "show", "--property=Version", "--value"])
  ) {
    return ["manager-version"];
  }
  for (const [operation, shape, unitIndex] of shapes) {
    if (args.length !== shape.length) continue;
    const matches = shape.every((value, index) =>
      index === unitIndex || args[index] === value
    );
    if (matches) return [operation, unitOf(args[unitIndex])];
  }
  throw new UnsupportedSystemdInvocationError();
}

export class UnsupportedSystemdInvocationError extends Error {
  constructor() {
    super("SYSTEMD_INVOCATION_UNSUPPORTED");
    this.name = "UnsupportedSystemdInvocationError";
  }
}
import {
  collected,
  Command,
  type CommandOptions,
  type CommandOutput,
  type CommandStatus,
  ProcessError,
  type SpawnedChild,
  statusOf,
} from "@bakery/config/process";
import { statSync } from "node:fs";
import { connect } from "node:net";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

export const SERVER_ARTIFACT_PROBE_LAUNCHER_PATH = fileURLToPath(
  new URL("infra/server-exec/artifact-probe.mjs", repositoryRoot),
);

export const SERVER_DRAFT_WORKER_LAUNCHER =
  "/workspace/infra/draft-worker/launch.sh";

export const SERVER_ANCESTORS_LAUNCHER = fileURLToPath(
  new URL("infra/server-exec/repository-ancestors.mjs", repositoryRoot),
);

export const SERVER_PLUGIN_TYPECHECK_LAUNCHER = fileURLToPath(
  new URL("infra/server-exec/plugin-typecheck.mjs", repositoryRoot),
);

const BROKERED_LAUNCHERS: ReadonlyMap<string, string> = new Map([
  [SERVER_ANCESTORS_LAUNCHER, "repository-ancestors"],
  [SERVER_PLUGIN_TYPECHECK_LAUNCHER, "plugin-typecheck"],
  [SERVER_DRAFT_WORKER_LAUNCHER, "draft-worker"],
  [SERVER_GIT_LAUNCHER, "git"],
  [SERVER_DRAFT_SYSTEMD_LAUNCHER, "draft-systemd"],
  [SERVER_ARTIFACT_PROBE_LAUNCHER_PATH, "artifact-probe"],
]);

const FRAME_STDOUT = 1;
const FRAME_STDERR = 2;
const FRAME_EXIT = 3;
const FRAME_REFUSED = 4;

type LauncherCommand = {
  spawn(): SpawnedChild;
  output(): Promise<CommandOutput>;
};

export function brokerSocketPath(): string | undefined {
  const value = process.env.BAKERY_SERVER_EXEC_BROKER;
  return value === undefined || value === "" ? undefined : value;
}

function withInterpreterSearchPath(options: CommandOptions): CommandOptions {
  const searchPath = process.env.PATH;
  if (options.env?.PATH !== undefined || searchPath === undefined) {
    return options;
  }
  return { ...options, env: { ...options.env, PATH: searchPath } };
}

export function fixedLauncherCommand(
  path: string,
  options: CommandOptions,
  socketPath: string | undefined = brokerSocketPath(),
): LauncherCommand {
  const launcher = BROKERED_LAUNCHERS.get(path);
  if (launcher === undefined) return new Command(path, options);
  if (socketPath === undefined) {
    return new Command(path, withInterpreterSearchPath(options));
  }
  return {
    spawn: () =>
      brokeredChild(socketPath, launcher, options, {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }),
    output: async () =>
      await brokeredChild(socketPath, launcher, options, {
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).output(),
  };
}

export function repositoryAncestorsCommand(
  path: string,
  ancestors: readonly string[],
  options: CommandOptions,
  socketPath: string | undefined = brokerSocketPath(),
): LauncherCommand {
  return socketPath === undefined
    ? new Command("/usr/bin/stat", {
      ...options,
      args: ["--format=%f:%u", "--", ...ancestors],
    })
    : fixedLauncherCommand(
      SERVER_ANCESTORS_LAUNCHER,
      { ...options, args: [path] },
      socketPath,
    );
}

export function pluginTypecheckCommand(
  compiler: string,
  directory: string,
  options: CommandOptions,
  socketPath: string | undefined = brokerSocketPath(),
): LauncherCommand {
  return socketPath === undefined
    ? new Command(compiler, {
      ...options,
      args: ["--project", "tsconfig.json"],
      cwd: directory,
    })
    : fixedLauncherCommand(
      SERVER_PLUGIN_TYPECHECK_LAUNCHER,
      { ...options, args: [directory] },
      socketPath,
    );
}

export function brokeredChild(
  socketPath: string,
  launcher: string,
  options: CommandOptions,
  defaults: Readonly<
    Record<"stdin" | "stdout" | "stderr", "piped" | "inherit" | "null">
  >,
): SpawnedChild {
  try {
    if (!statSync(socketPath).isSocket()) throw new Error("not a socket");
  } catch {
    throw new ProcessError("ENOENT", "the exec broker is unavailable");
  }
  const stdinMode = options.stdin ?? defaults.stdin;
  const stdoutMode = options.stdout ?? defaults.stdout;
  const stderrMode = options.stderr ?? defaults.stderr;
  const socket = connect(socketPath);
  socket.on("error", () => undefined);
  socket.write(
    JSON.stringify({ launcher, args: [...(options.args ?? [])] }) + "\n",
  );
  if (stdinMode !== "piped") socket.end();
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let err!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start: (controller) => {
      out = controller;
    },
  });
  const stderr = new ReadableStream<Uint8Array>({
    start: (controller) => {
      err = controller;
    },
  });
  let settled = false;
  let resolveStatus!: (status: CommandStatus) => void;
  const status = new Promise<CommandStatus>((resolve) => {
    resolveStatus = resolve;
  });
  const close = (result: CommandStatus) => {
    if (settled) return;
    settled = true;
    options.signal?.removeEventListener("abort", kill);
    for (const controller of [out, err]) {
      try {
        controller.close();
      } catch {
        continue;
      }
    }
    resolveStatus(result);
  };
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5) {
      const length = buffer.readUInt32BE(1);
      if (buffer.length < 5 + length) break;
      const type = buffer.readUInt8(0);
      const body = buffer.subarray(5, 5 + length);
      buffer = buffer.subarray(5 + length);
      if (type === FRAME_STDOUT && stdoutMode === "piped" && !settled) {
        out.enqueue(new Uint8Array(body));
      } else if (type === FRAME_STDERR && stderrMode === "piped" && !settled) {
        err.enqueue(new Uint8Array(body));
      } else if (type === FRAME_EXIT) {
        const exit = JSON.parse(body.toString("utf8")) as {
          code: number | null;
          signal: NodeJS.Signals | null;
        };
        close(statusOf(exit.code, exit.signal));
      } else if (type === FRAME_REFUSED) {
        close(statusOf(BROKER_REFUSED_EXIT, null));
      }
    }
  });
  socket.once("close", () => close(statusOf(BROKER_UNREACHABLE_EXIT, null)));
  const kill = () => {
    socket.destroy();
    close(statusOf(null, "SIGKILL"));
  };
  if (options.signal?.aborted) kill();
  options.signal?.addEventListener("abort", kill, { once: true });
  const stdin = new WritableStream<Uint8Array>({
    write: (chunk) =>
      new Promise<void>((resolve, reject) => {
        if (stdinMode !== "piped") {
          reject(
            new ProcessError("ERR_STREAM_UNAVAILABLE", "stdin is not piped"),
          );
          return;
        }
        socket.write(chunk, (error) => (error ? reject(error) : resolve()));
      }),
    close: () => {
      socket.end();
    },
    abort: () => {
      socket.end();
    },
  });
  return {
    pid: 0,
    stdin,
    stdout,
    stderr,
    status,
    output: async () => {
      const [stdoutBytes, stderrBytes, result] = await Promise.all([
        collected(stdout),
        collected(stderr),
        status,
      ]);
      return { ...result, stdout: stdoutBytes, stderr: stderrBytes };
    },
    kill: () => kill(),
    ref: () => socket.ref(),
    unref: () => socket.unref(),
    [Symbol.asyncDispose]: async () => {
      if (!settled) kill();
      await status;
    },
  };
}
