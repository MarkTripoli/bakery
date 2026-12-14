import * as fs from "node:fs";
import net from "node:net";
import workerThreads from "node:worker_threads";
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { isLocalIpc, netRefusal, permissionState } from "./lane-grants.mjs";
import {
  announceSpawnRefusal,
  resolveOnPath,
  spawnRefusal,
} from "./spawn-allow.mjs";

export class NotCapable extends Error {
  name = "NotCapable";
}

function refuseSocketsWithoutNetGrant(owner, method) {
  const original = owner[method];
  owner[method] = function (...args) {
    const refusal = isLocalIpc(args) ? undefined : netRefusal();
    if (refusal !== undefined && !refuseAfterLookup(args, refusal)) {
      throw new NotCapable(refusal);
    }
    return Reflect.apply(original, this, args);
  };
}
function refuseAfterLookup(args, refusal) {
  const holder = Array.isArray(args[0]) ? args[0] : args;
  const options = holder[0];
  if (
    typeof options?.lookup !== "function" ||
    typeof options.host !== "string" || net.isIP(options.host) !== 0
  ) {
    return false;
  }
  holder[0] = {
    ...options,
    lookup: (host, lookupOptions, done) =>
      options.lookup(
        host,
        lookupOptions,
        (error, ...answer) => done(error ?? new NotCapable(refusal), ...answer),
      ),
  };
  return true;
}
refuseSocketsWithoutNetGrant(net.Socket.prototype, "connect");
refuseSocketsWithoutNetGrant(net.Server.prototype, "listen");

function refuseWithoutNetGrant(owner, matching, refuse) {
  for (const method of Object.getOwnPropertyNames(owner)) {
    if (!matching.test(method)) continue;
    const original = owner[method];
    if (typeof original !== "function") continue;
    const guarded = function (...args) {
      const refusal = netRefusal();
      if (refusal !== undefined) return refuse(new NotCapable(refusal));
      return Reflect.apply(original, this, args);
    };
    for (const symbol of Object.getOwnPropertySymbols(original)) {
      Object.defineProperty(
        guarded,
        symbol,
        Object.getOwnPropertyDescriptor(original, symbol),
      );
    }
    owner[method] = guarded;
  }
}
const throwNow = (error) => {
  throw error;
};
const rejectLater = (error) => Promise.reject(error);
const NAME_LOOKUPS = /^(lookup|resolve|reverse)/;
refuseWithoutNetGrant(dns, NAME_LOOKUPS, throwNow);
refuseWithoutNetGrant(dns.Resolver.prototype, NAME_LOOKUPS, throwNow);
refuseWithoutNetGrant(dns.promises, NAME_LOOKUPS, rejectLater);
refuseWithoutNetGrant(
  dns.promises.Resolver.prototype,
  NAME_LOOKUPS,
  rejectLater,
);
refuseWithoutNetGrant(
  dgram.Socket.prototype,
  /^(bind|connect|send)$/,
  throwNow,
);
function startsNothing(command, spawnPath) {
  if (command.startsWith("/")) return !fs.existsSync(command);
  if (command.includes("/")) return false;
  return [spawnPath, process.env.PATH].every((searchPath) =>
    resolveOnPath(command, searchPath ?? "") === undefined
  );
}
function assertMayStart(command, spawnPath) {
  if (!startsNothing(command, spawnPath)) assertMayRun(command);
}
const spawnProcess = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (options) {
  const path = options.envPairs?.find((pair) => pair.startsWith("PATH="));
  assertMayStart(options.file, path?.slice("PATH=".length));
  return Reflect.apply(spawnProcess, this, [options]);
};
const shellOf = (options) =>
  typeof options?.shell === "string" ? options.shell : "/bin/sh";
const executableOf = (file, args, options) => {
  const chosen = Array.isArray(args) ? options : args;
  return chosen?.shell ? shellOf(chosen) : file;
};
function refuseUngrantedSync(method, commandOf) {
  const original = childProcess[method];
  childProcess[method] = (...args) => {
    const env = args.find((arg) => arg?.env !== undefined)?.env;
    assertMayStart(commandOf(...args), env?.PATH);
    return original(...args);
  };
}
refuseUngrantedSync("spawnSync", executableOf);
refuseUngrantedSync("execFileSync", executableOf);
refuseUngrantedSync("execSync", (_command, options) => shellOf(options));
workerThreads.Worker = class extends workerThreads.Worker {
  constructor(source, options) {
    if (options?.eval) {
      const refusal = netRefusal();
      if (refusal !== undefined) throw new NotCapable(refusal);
      if (permissionState({ name: "run" }) !== "granted") {
        throw new NotCapable("Requires run access, run again with --allow-run");
      }
    }
    super(source, options);
  }
};
syncBuiltinESMExports();

const signalProcess = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (permissionState({ name: "run" }) !== "granted") {
    throw new NotCapable("Requires run access, run again with --allow-run");
  }
  return signalProcess(pid, signal);
};
function assertMayRun(command) {
  const refusal = spawnRefusal(command);
  if (refusal === undefined) return;
  const error = new NotCapable(refusal);
  announceSpawnRefusal(error);
  throw error;
}

const PROCESS_EVENTS = {
  unhandledrejection: "unhandledRejection",
  unload: "exit",
  beforeunload: "beforeExit",
  error: "uncaughtException",
};
const registered = new WeakMap();

function eventFor(type, args) {
  if (type === "unhandledrejection") {
    return { type, reason: args[0], promise: args[1], preventDefault() {} };
  }
  if (type === "error") {
    return {
      type,
      error: args[0],
      message: args[0]?.message,
      preventDefault() {},
    };
  }
  return { type };
}

const suspendedRunnerHandlers = [];
const rejectionListeners = new Set();

function suspendRunnerRejectionHandlers() {
  if (rejectionListeners.size > 0) return;
  suspendedRunnerHandlers.push(...process.listeners("unhandledRejection"));
  process.removeAllListeners("unhandledRejection");
}

function restoreRunnerRejectionHandlers() {
  if (rejectionListeners.size > 0) return;
  for (const handler of suspendedRunnerHandlers.splice(0)) {
    process.on("unhandledRejection", handler);
  }
}

globalThis.addEventListener ??= (type, listener) => {
  const processEvent = PROCESS_EVENTS[type];
  if (processEvent === undefined) return;
  const wrapped = (...args) => listener(eventFor(type, args));
  registered.set(listener, wrapped);
  if (type === "unhandledrejection") {
    suspendRunnerRejectionHandlers();
    rejectionListeners.add(listener);
  }
  process.on(processEvent, wrapped);
};
globalThis.removeEventListener ??= (type, listener) => {
  const processEvent = PROCESS_EVENTS[type];
  const wrapped = registered.get(listener);
  if (processEvent === undefined || wrapped === undefined) return;
  process.off(processEvent, wrapped);
  if (type === "unhandledrejection") {
    rejectionListeners.delete(listener);
    restoreRunnerRejectionHandlers();
  }
};

class MemoryStorage {
  #items = new Map();
  get length() {
    return this.#items.size;
  }
  key(index) {
    return [...this.#items.keys()][index] ?? null;
  }
  getItem(key) {
    return this.#items.get(String(key)) ?? null;
  }
  setItem(key, value) {
    this.#items.set(String(key), String(value));
  }
  removeItem(key) {
    this.#items.delete(String(key));
  }
  clear() {
    this.#items.clear();
  }
}

const NativeRequest = globalThis.Request;
const nativeFetch = globalThis.fetch;

function streamsBody(init) {
  const body = init?.body;
  return body !== null && body !== undefined && init.duplex === undefined &&
    (body instanceof ReadableStream ||
      typeof body[Symbol.asyncIterator] === "function");
}

function withDuplex(init) {
  return streamsBody(init) ? { ...init, duplex: "half" } : init;
}

class DuplexRequest extends NativeRequest {
  constructor(input, init) {
    super(input, withDuplex(init));
  }

  static [Symbol.hasInstance](value) {
    return value instanceof NativeRequest;
  }
}

globalThis.Request = DuplexRequest;
globalThis.fetch = (input, init) => nativeFetch(input, withDuplex(init));

globalThis.sessionStorage ??= new MemoryStorage();
globalThis.localStorage ??= new MemoryStorage();
