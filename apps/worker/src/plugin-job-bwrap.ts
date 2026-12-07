import { Command } from "@bakery/config/process";
import { statSync } from "node:fs";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  judgeProbeOutput,
  PROBE_PROGRAM,
  startProcessJob,
} from "./plugin-job-process.ts";
import type {
  ContainmentProbe,
  ContainmentRuntime,
  PluginJobLimits,
  PluginJobSpec,
  RunningPluginJob,
} from "./plugin-job-runtime.ts";

/**
 * The bubblewrap containment runtime for plugin jobs (#29, B14.02, slice B).
 *
 * It needs no daemon and no root, only unprivileged user namespaces. Many hosts
 * block those (Ubuntu 24.04 does by default through AppArmor), and then the
 * probe says so and jobs are refused; nothing here falls back to running bare.
 *
 * What it bounds: no network (own namespace), a read-only root with the home,
 * run and mount directories hidden, own PID and IPC namespaces, no
 * capabilities, no new privileges, a CPU-seconds cap, a data-size cap, a
 * process-count cap and no file larger than zero bytes written outside tmpfs.
 * The host still enforces the wall-clock and output limits.
 */

export const BWRAP_FLAG = "BAKERY_PLUGIN_JOBS_BWRAP";

/**
 * Host directories a job must not see into. Each is hidden behind an empty
 * tmpfs only when it exists: the root is bound read-only, so bubblewrap cannot
 * create a mount point for a directory the host does not have, and a host
 * without `/media` (Arch has none) would otherwise never start a job.
 */
export const HIDDEN_DIRS = [
  "/run",
  "/home",
  "/root",
  "/mnt",
  "/media",
  "/var/tmp",
  // The production layout keeps the worker's own environment here: the host
  // token in worker.env, secrets.key and the other env files. The job runs as
  // the worker's user, so the read-only root alone would leave them readable.
  "/etc/bakery",
] as const;

/**
 * Where a job's code appears. It sits under `/tmp`, the one directory the
 * boundary always creates itself, so mounting it needs nothing from the host.
 */
export const BWRAP_CODE_MOUNT = "/tmp/code";

/** What a job's own `PATH` is. The worker's environment never reaches it. */
const JOB_PATH = "/usr/local/bin:/usr/bin:/bin";

export type BoundaryOptions = Readonly<{
  /**
   * Extra host paths to hide, such as the worker's state directory and the
   * files it keeps secrets in. A directory is hidden behind an empty tmpfs and
   * a file behind an empty file, so neither can be read.
   */
  hide?: readonly string[];
  /** Whether a host directory exists; a test swaps this. */
  exists?: (path: string) => boolean;
  /** What a host path is, or undefined when it is absent; a test swaps this. */
  stat?: (path: string) => "dir" | "file" | undefined;
}>;

function hostKind(path: string): "dir" | "file" | undefined {
  try {
    const info = statSync(path);
    return info.isDirectory() ? "dir" : info.isFile() ? "file" : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The boundary every job and the probe run in. Exported so the probe proves the
 * boundary a job will have, and so a test can swap in a weaker one and see the
 * probe refuse it.
 */
export function boundaryArgs(options: BoundaryOptions = {}): string[] {
  const stat = options.stat ??
    (options.exists
      ? (path: string) => options.exists!(path) ? "dir" as const : undefined
      : hostKind);
  const kinds = new Map<string, "dir" | "file">();
  for (const path of new Set([...HIDDEN_DIRS, ...(options.hide ?? [])])) {
    const kind = stat(path);
    if (kind !== undefined) kinds.set(path, kind);
  }
  return [
    "--die-with-parent",
    "--new-session",
    "--unshare-user",
    "--unshare-pid",
    "--unshare-net",
    "--unshare-ipc",
    "--unshare-uts",
    "--cap-drop",
    "ALL",
    // The worker's environment holds its secrets; a job starts with nothing
    // but what it needs to run.
    "--clearenv",
    "--setenv",
    "PATH",
    JOB_PATH,
    "--setenv",
    "HOME",
    "/tmp",
    "--ro-bind",
    "/",
    "/",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    // A directory is replaced by an empty tmpfs. A file is covered by an empty
    // file, because a tmpfs cannot be mounted over one.
    ...[...kinds].flatMap(([path, kind]) =>
      kind === "dir" ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path]
    ),
  ];
}

/** The `prlimit` wrapper that caps what bubblewrap itself cannot. */
export function limitArgs(limits: PluginJobLimits): string[] {
  return [
    "prlimit",
    `--cpu=${Math.max(1, Math.ceil(limits.timeoutMs / 1000) * limits.cpus)}`,
    `--data=${limits.memoryBytes}`,
    `--nproc=${limits.pids}`,
    "--nofile=256",
    "--core=0",
  ];
}

const TYPESCRIPT_MODULE = /\.m?ts$/;

const LOAD_STRIPPED_TYPESCRIPT = "data:text/javascript," + encodeURIComponent(
  [
    'import { readFileSync } from "node:fs";',
    'import { registerHooks } from "node:module";',
    "registerHooks({ load: (url, context, next) =>",
    `  ${TYPESCRIPT_MODULE}.test(url)`,
    '    ? { format: "module", source: readFileSync(new URL(url)), shortCircuit: true }',
    "    : next(url, context) });",
  ].join("\n"),
);

export function withoutJit(command: readonly string[]): readonly string[] {
  const [program, ...rest] = command;
  return program === "node"
    ? [program, "--jitless", "--import", LOAD_STRIPPED_TYPESCRIPT, ...rest]
    : command;
}

function strippedWhereNodeCan(source: string): string {
  try {
    return stripTypeScriptTypes(source);
  } catch {
    return source;
  }
}

async function copyWithoutTypes(codeDir: string): Promise<string> {
  const copy = await mkdtemp(join(tmpdir(), "bakery-plugin-js-"));
  try {
    await cp(codeDir, copy, { recursive: true });
    const entries = await readdir(copy, {
      recursive: true,
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isFile() || !TYPESCRIPT_MODULE.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      await writeFile(
        path,
        strippedWhereNodeCan(await readFile(path, "utf8")),
      );
    }
    return copy;
  } catch (error) {
    await rm(copy, { recursive: true, force: true });
    throw error;
  }
}

export type BwrapRuntimeOptions = Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  bwrap?: string;
  /** Builds the boundary; a test swaps this to prove the probe notices. */
  boundary?: typeof boundaryArgs;
  /** Host directories to hide beyond the defaults, such as the worker's state directory. */
  hide?: readonly string[];
}>;

type Output = { code: number; stdout: string; stderr: string };

async function run(bin: string, args: string[]): Promise<Output | null> {
  try {
    const out = await new Command(bin, {
      args,
      stdout: "piped",
      stderr: "piped",
    }).output();
    return {
      code: out.code,
      stdout: new TextDecoder().decode(out.stdout),
      stderr: new TextDecoder().decode(out.stderr),
    };
  } catch {
    return null;
  }
}

/**
 * Why bubblewrap could not start the probe, in words an operator can act on.
 * Only a refusal to make the namespace is blamed on the host's policy; any
 * other failure says what bubblewrap printed, so a setup mistake is not
 * reported as a missing kernel feature.
 */
export function refusalReason(stderr: string): string {
  const said = stderr.trim().split("\n").at(-1)?.slice(0, 200) ?? "";
  if (
    /uid map|user namespace|setting up uid|Operation not permitted/i.test(said)
  ) {
    return "the host does not allow unprivileged user namespaces, so bubblewrap cannot contain a job here";
  }
  return said.length > 0
    ? `bubblewrap could not start the boundary: ${said}`
    : "bubblewrap could not start the boundary and said nothing";
}

export function createBwrapRuntime(
  options: BwrapRuntimeOptions = {},
): ContainmentRuntime {
  const env = options.env ?? { ...process.env };
  const bin = options.bwrap ?? "bwrap";
  const boundary = () =>
    (options.boundary ?? boundaryArgs)({
      hide: options.hide,
    });
  const probeLimits: PluginJobLimits = {
    cpus: 1,
    memoryBytes: 128 * 1024 * 1024,
    pids: 32,
    timeoutMs: 30_000,
    outputBytes: 4096,
    lineBytes: 4096,
  };
  const unsupported = (reason: string): ContainmentProbe => ({
    supported: false,
    runtime: "bwrap",
    reason,
  });

  return {
    name: "bwrap",
    codeMount: BWRAP_CODE_MOUNT,
    async probe() {
      if (env[BWRAP_FLAG] !== "1") {
        return unsupported(
          `the bubblewrap runtime is not enabled on this worker (set ${BWRAP_FLAG}=1)`,
        );
      }
      const version = await run(bin, ["--version"]);
      if (version === null || version.code !== 0) {
        return unsupported("bubblewrap is not installed");
      }
      const limits = await run("prlimit", ["--version"]);
      if (limits === null || limits.code !== 0) {
        return unsupported("prlimit is not installed, so limits cannot be set");
      }
      const probe = await run(bin, [
        ...boundary(),
        "--",
        ...limitArgs(probeLimits),
        "sh",
        "-c",
        PROBE_PROGRAM,
      ]);
      if (probe === null || probe.code !== 0) {
        return unsupported(refusalReason(probe?.stderr ?? ""));
      }
      return judgeProbeOutput("bwrap", probe.stdout);
    },

    async start(spec: PluginJobSpec): Promise<RunningPluginJob> {
      const copy = spec.command[0] === "node"
        ? await copyWithoutTypes(spec.codeDir)
        : null;
      const discardCopy = async () => {
        if (copy !== null) await rm(copy, { recursive: true, force: true });
      };
      try {
        return startProcessJob({
          bin,
          args: [
            ...boundary(),
            "--ro-bind",
            copy ?? spec.codeDir,
            BWRAP_CODE_MOUNT,
            "--chdir",
            BWRAP_CODE_MOUNT,
            "--",
            ...limitArgs(spec.limits),
            ...withoutJit(spec.command),
          ],
          limits: spec.limits,
          env: { PATH: process.env.PATH ?? JOB_PATH },
          cleanup: async () => {
            await discardCopy();
            return { oomKilled: false };
          },
        });
      } catch (error) {
        await discardCopy();
        throw error;
      }
    },
  };
}
