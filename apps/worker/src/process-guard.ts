import childProcess, { ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import inspector from "node:inspector";
import inspectorPromises from "node:inspector/promises";
import {
  BindingNotAllowedError,
  guardEnvironmentEntries,
  NET_GUARD_BOOTSTRAP,
  RunNotAllowedError,
  setGuardEnvironment,
} from "./net-guard.ts";

export const RUN_ALLOW_ENVIRONMENT_NAME = "BAKERY_WORKER_RUN_ALLOW";

const DENIED_BINDINGS: ReadonlySet<string> = new Set([
  "cares_wrap",
  "inspector",
  "worker",
  "js_stream",
  "pipe_wrap",
  "process_wrap",
  "spawn_sync",
  "stream_wrap",
  "tcp_wrap",
  "tls_wrap",
  "udp_wrap",
]);

export function parseRunAllowlist(value: string | undefined): string[] {
  return (value ?? "").split(",").map((entry) => entry.trim()).filter((entry) =>
    entry !== ""
  );
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function resolveExecutable(
  file: string,
  searchPath: string | undefined,
): string | undefined {
  if (file.includes("/")) {
    return realpathOrUndefined(isAbsolute(file) ? file : resolve(file));
  }
  for (const directory of (searchPath ?? "").split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const found = realpathOrUndefined(join(directory, file));
    if (found !== undefined) return found;
  }
  return undefined;
}

type Launch = { nodeChild: boolean };

const PERMISSION_FLAG =
  /^--(no-)?(experimental-)?(permission|allow-[a-z-]+)(=|$)/;

function refuseUnsafeNodeFlags(
  file: string,
  args: readonly string[],
  nodeOptions: string | undefined,
): void {
  const inherited = new Set(
    process.execArgv.filter((arg) => PERMISSION_FLAG.test(arg)),
  );
  const requested = [...args, ...(nodeOptions?.split(/\s+/) ?? [])];
  if (
    requested.some((arg) => PERMISSION_FLAG.test(arg) && !inherited.has(arg))
  ) {
    throw new RunNotAllowedError(`${file} with permission flags`);
  }
}

export function installProcessGuard(allowed: readonly string[]): void {
  const allowedReal = new Set(
    allowed.flatMap((entry) => {
      const real = realpathOrUndefined(entry);
      return real === undefined ? [] : [real];
    }),
  );
  const nodeReal = realpathOrUndefined(process.execPath);
  setGuardEnvironment(RUN_ALLOW_ENVIRONMENT_NAME, allowed.join(","));

  const check = (file: string, searchPath: string | undefined): Launch => {
    const real = resolveExecutable(file, searchPath);
    if (real === undefined || !allowedReal.has(real)) {
      throw new RunNotAllowedError(file);
    }
    return { nodeChild: real === nodeReal };
  };

  const lock = (target: object, name: string, value: unknown) =>
    Object.defineProperty(target, name, {
      value,
      writable: false,
      configurable: false,
      enumerable: false,
    });

  const spawnHolder = ChildProcess.prototype as unknown as {
    spawn: (this: ChildProcess, options: unknown) => unknown;
  };
  const originalSpawn = spawnHolder.spawn;
  lock(
    ChildProcess.prototype,
    "spawn",
    function (
      this: ChildProcess,
      options: { file: string; args?: string[]; envPairs?: string[] },
    ) {
      const pairs = options.envPairs ?? [];
      const searchPath = pairs.find((pair) => pair.startsWith("PATH="))?.slice(
        5,
      );
      const launch = check(options.file, searchPath);
      if (launch.nodeChild) {
        const args = options.args ?? [options.file];
        refuseUnsafeNodeFlags(
          options.file,
          args.slice(1),
          pairs.find((pair) => pair.startsWith("NODE_OPTIONS="))?.slice(13),
        );
        options.args = [
          args[0],
          "--import",
          NET_GUARD_BOOTSTRAP,
          "--no-addons",
          "--disable-sigusr1",
          ...args.slice(1),
        ];
        const entries = guardEnvironmentEntries();
        options.envPairs = [
          ...pairs.filter((pair) => !(pair.split("=")[0] in entries)),
          ...Object.entries(entries).map(([name, value]) => `${name}=${value}`),
        ];
      }
      return Reflect.apply(originalSpawn, this, [options]);
    },
  );

  type SyncOptions = { env?: NodeJS.ProcessEnv; shell?: boolean | string };
  const shellOf = (options: SyncOptions | undefined): string =>
    typeof options?.shell === "string" ? options.shell : "/bin/sh";
  const guardedSync = <Result>(
    original: (...args: unknown[]) => Result,
    shellCommand: boolean,
  ) =>
  (...args: unknown[]): Result => {
    const listed = Array.isArray(args[1]);
    const options = (shellCommand ? args[1] : listed ? args[2] : args[1]) as
      | SyncOptions
      | undefined;
    const searchPath = (options?.env ?? process.env).PATH;
    if (shellCommand || options?.shell) {
      check(shellOf(options), searchPath);
      return Reflect.apply(original, undefined, args);
    }
    const file = String(args[0]);
    if (!check(file, searchPath).nodeChild) {
      return Reflect.apply(original, undefined, args);
    }
    refuseUnsafeNodeFlags(
      file,
      listed ? (args[1] as string[]) : [],
      (options?.env ?? process.env).NODE_OPTIONS,
    );
    return Reflect.apply(original, undefined, [
      file,
      [
        "--import",
        NET_GUARD_BOOTSTRAP,
        "--no-addons",
        "--disable-sigusr1",
        ...(listed ? (args[1] as string[]) : []),
      ],
      {
        ...options,
        env: { ...(options?.env ?? process.env), ...guardEnvironmentEntries() },
      },
    ]);
  };
  lock(
    childProcess,
    "spawnSync",
    guardedSync(
      childProcess.spawnSync as (...args: unknown[]) => unknown,
      false,
    ),
  );
  lock(
    childProcess,
    "execFileSync",
    guardedSync(
      childProcess.execFileSync as (...args: unknown[]) => unknown,
      false,
    ),
  );
  lock(
    childProcess,
    "execSync",
    guardedSync(childProcess.execSync as (...args: unknown[]) => unknown, true),
  );

  const bindingHolder = process as unknown as {
    binding: (name: string) => unknown;
  };
  const originalBinding = bindingHolder.binding;
  lock(process, "binding", (name: string) => {
    if (DENIED_BINDINGS.has(name)) throw new BindingNotAllowedError(name);
    return originalBinding.call(process, name);
  });
  for (const name of ["dlopen", "_linkedBinding", "execve", "_debugProcess"]) {
    lock(process, name, () => {
      throw new BindingNotAllowedError(name);
    });
  }
  for (const target of [inspector, inspectorPromises]) {
    for (const name of ["open", "waitForDebugger"] as const) {
      lock(target, name, () => {
        throw new BindingNotAllowedError(`inspector.${name}`);
      });
    }
  }
  syncBuiltinESMExports();
}
