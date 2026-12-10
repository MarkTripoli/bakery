import dgram from "node:dgram";
import dns from "node:dns";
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

export type LoopbackGrants = Readonly<{
  permitConnect(port: number): () => void;
  permitListen(): () => void;
}>;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
]);
const connectGrants = new Map<number, number>();
let listenGrants = 0;
let grantsIssued = false;

function release(count: number | undefined): number | undefined {
  return count === undefined || count <= 1 ? undefined : count - 1;
}

export function issueLoopbackGrants(): LoopbackGrants {
  if (grantsIssued) throw new Error("LOOPBACK_GRANTS_ALREADY_ISSUED");
  grantsIssued = true;
  return Object.freeze({
    permitConnect(port: number): () => void {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("LOOPBACK_GRANT_PORT_INVALID");
      }
      connectGrants.set(port, (connectGrants.get(port) ?? 0) + 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const next = release(connectGrants.get(port));
        if (next === undefined) connectGrants.delete(port);
        else connectGrants.set(port, next);
      };
    },
    permitListen(): () => void {
      listenGrants += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        listenGrants -= 1;
      };
    },
  });
}

function loopbackGranted(
  operation: "connect" | "listen",
  endpoint: NetEndpoint,
): boolean {
  if (!LOOPBACK_HOSTS.has(normalizeHost(endpoint.host))) return false;
  return operation === "connect"
    ? connectGrants.has(endpoint.port)
    : listenGrants > 0 && endpoint.port === 0;
}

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

export class RunNotAllowedError extends Error {
  readonly code = "ERR_RUN_NOT_ALLOWED";
  constructor(file: string) {
    super(`running ${file} is outside the worker run allowlist`);
    this.name = "RunNotAllowedError";
  }
}

export class BindingNotAllowedError extends Error {
  readonly code = "ERR_BINDING_NOT_ALLOWED";
  constructor(name: string) {
    super(`${name} is not available to the worker`);
    this.name = "BindingNotAllowedError";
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
      return options.path.startsWith("\0")
        ? { endpoint: { host: "abstract-unix-socket", port: 0 } }
        : { local: true };
    }
    return {
      endpoint: {
        host: typeof options.host === "string" ? options.host : defaultHost,
        port: Number(options.port),
      },
    };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) {
    return first.startsWith("\0")
      ? { endpoint: { host: "abstract-unix-socket", port: 0 } }
      : { local: true };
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
    if (
      "endpoint" in requested &&
      !isNetAllowed(allowed, requested.endpoint) &&
      !loopbackGranted(operation, requested.endpoint)
    ) {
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
  lock(workerThreads, "Worker", refusedWorkerClass());
  guardDns(frozen, lock);
  syncBuiltinESMExports();
}

function refusedWorkerClass(): typeof workerThreads.Worker {
  class RefusedWorker {
    constructor() {
      throw new BindingNotAllowedError("worker_threads");
    }
  }
  return RefusedWorker as unknown as typeof workerThreads.Worker;
}

function guardDns(
  allowed: readonly NetEndpoint[],
  lock: (target: object, name: string, value: unknown) => unknown,
): void {
  const hosts = new Set([
    "localhost",
    ...allowed.map((entry) => normalizeHost(entry.host)),
  ]);
  const refuse = function () {
    throw new BindingNotAllowedError("dns resolver");
  };
  for (const target of [dns, dns.promises] as const) {
    const original = target.lookup as (...args: unknown[]) => unknown;
    const guardedLookup = function (this: unknown, ...args: unknown[]) {
      const host = args[0];
      if (
        typeof host === "string" && host !== "" && net.isIP(host) === 0 &&
        !hosts.has(normalizeHost(host))
      ) {
        throw new NetNotAllowedError("connect", { host, port: 0 });
      }
      return Reflect.apply(original, this, args);
    };
    Object.defineProperties(
      guardedLookup,
      Object.getOwnPropertyDescriptors(original),
    );
    lock(target, "lookup", guardedLookup);
    for (const name of Object.keys(target)) {
      if (/^(resolve|reverse)|^Resolver$|^lookupService$/.test(name)) {
        lock(target, name, refuse);
      }
    }
  }
}

export function netGuardInstalled(): boolean {
  return installed;
}
