import dgram from "node:dgram";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import workerThreads from "node:worker_threads";
import { fileURLToPath } from "node:url";

export const NET_ALLOW_ENVIRONMENT_NAME = "BAKERY_WORKER_NET_ALLOW";

export const NET_GUARD_BOOTSTRAP = fileURLToPath(
  new URL("./net-guard-bootstrap.ts", import.meta.url),
);

const guardEnvironment = new Map<string, string>();

export function setGuardEnvironment(name: string, value: string): void {
  guardEnvironment.set(name, value);
}

export function guardEnvironmentEntries(): Record<string, string> {
  return Object.fromEntries(guardEnvironment);
}

export type NetEndpoint = { host: string; port: number };

export class NetNotAllowedError extends Error {
  readonly code = "ERR_NET_NOT_ALLOWED";
  constructor(operation: "connect" | "listen", endpoint: NetEndpoint);
  constructor(operation: "udp");
  constructor(operation: "connect" | "listen" | "udp", endpoint?: NetEndpoint) {
    super(
      endpoint === undefined
        ? "UDP sockets are outside the worker network allowlist"
        : `${operation} to ${endpoint.host}:${endpoint.port} is outside the worker network allowlist`,
    );
    this.name = "NetNotAllowedError";
  }
}

function normalizeHost(host: string): string {
  const bare = host.startsWith("[") && host.endsWith("]")
    ? host.slice(1, -1)
    : host;
  return bare.toLowerCase();
}

export function parseNetAllowlist(value: string | undefined): NetEndpoint[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const split = entry.lastIndexOf(":");
      const port = Number(entry.slice(split + 1));
      if (split <= 0 || !Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`NET_ALLOWLIST_ENTRY_INVALID ${entry}`);
      }
      return { host: normalizeHost(entry.slice(0, split)), port };
    });
}

export function isNetAllowed(
  allowed: readonly NetEndpoint[],
  endpoint: NetEndpoint,
): boolean {
  const host = normalizeHost(endpoint.host);
  return allowed.some((entry) =>
    entry.host === host && entry.port === endpoint.port
  );
}

type Requested = { endpoint: NetEndpoint } | { local: true };

function requestedEndpoint(
  args: readonly unknown[],
  defaultHost: string,
): Requested {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof first === "object" && first !== null) {
    const options = first as { host?: unknown; port?: unknown; path?: unknown };
    if (typeof options.path === "string" && options.port === undefined) {
      return { local: true };
    }
    return {
      endpoint: {
        host: typeof options.host === "string" ? options.host : defaultHost,
        port: Number(options.port),
      },
    };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) {
    return { local: true };
  }
  return {
    endpoint: {
      host: typeof args[1] === "string" ? args[1] : defaultHost,
      port: Number(first),
    },
  };
}

function guarded<Self, Args extends unknown[], Result>(
  original: (this: Self, ...args: Args) => Result,
  operation: "connect" | "listen",
  defaultHost: string,
  allowed: readonly NetEndpoint[],
): (this: Self, ...args: Args) => Result {
  return function (this: Self, ...args: Args): Result {
    const requested = requestedEndpoint(args, defaultHost);
    if ("endpoint" in requested && !isNetAllowed(allowed, requested.endpoint)) {
      throw new NetNotAllowedError(operation, requested.endpoint);
    }
    return Reflect.apply(original, this, args) as Result;
  };
}

let installed = false;

export function installNetGuard(allowed: readonly NetEndpoint[]): void {
  if (installed) throw new Error("NET_GUARD_ALREADY_INSTALLED");
  installed = true;
  const frozen = Object.freeze(allowed.map((entry) => ({ ...entry })));
  setGuardEnvironment(
    NET_ALLOW_ENVIRONMENT_NAME,
    frozen.map((entry) => `${entry.host}:${entry.port}`).join(","),
  );
  const lock = (
    target: object,
    name: string,
    value: unknown,
  ) =>
    Object.defineProperty(target, name, {
      value,
      writable: false,
      configurable: false,
      enumerable: false,
    });
  lock(
    net.Socket.prototype,
    "connect",
    guarded(net.Socket.prototype.connect, "connect", "localhost", frozen),
  );
  lock(
    net.Server.prototype,
    "listen",
    guarded(net.Server.prototype.listen, "listen", "::", frozen),
  );
  for (const name of ["bind", "connect", "send"] as const) {
    lock(dgram.Socket.prototype, name, () => {
      throw new NetNotAllowedError("udp");
    });
  }
  lock(workerThreads, "Worker", guardedWorkerClass());
  syncBuiltinESMExports();
}

function guardedWorkerClass(): typeof workerThreads.Worker {
  return class GuardedWorker extends workerThreads.Worker {
    constructor(
      filename: ConstructorParameters<typeof workerThreads.Worker>[0],
      options: workerThreads.WorkerOptions = {},
    ) {
      const requested = typeof options.env === "object" && options.env !== null
        ? options.env
        : process.env;
      super(filename, {
        ...options,
        env: { ...requested, ...guardEnvironmentEntries() },
        execArgv: [
          "--import",
          NET_GUARD_BOOTSTRAP,
          ...(options.execArgv ?? process.execArgv),
        ],
      });
    }
  };
}

export function netGuardInstalled(): boolean {
  return installed;
}
