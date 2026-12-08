import { before, test } from "node:test";
import { resolve as resolveName } from "node:dns/promises";
import { inspect } from "node:util";
import {
  connect,
  connectTls,
  listen,
  serve,
  upgradeWebSocket,
} from "./deno-net.mjs";
import { spawn, spawnSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { readdir, stat as statAsync } from "node:fs/promises";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { Writable } from "node:stream";
import { join } from "node:path";
import { arch, platform } from "node:os";
import net from "node:net";
import workerThreads from "node:worker_threads";
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";
import { isLocalIpc, netRefusal, permissionState } from "./lane-grants.mjs";
import { resolveOnPath, spawnRefusal } from "./spawn-allow.mjs";

class NotFound extends Error {
  name = "NotFound";
}
class AlreadyExists extends Error {
  name = "AlreadyExists";
}
class PermissionDenied extends Error {
  name = "PermissionDenied";
}
class NotCapable extends Error {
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
class AddrInUse extends Error {
  name = "AddrInUse";
}
class NotADirectory extends Error {
  name = "NotADirectory";
}

const ERROR_FOR_CODE = {
  ENOENT: NotFound,
  EEXIST: AlreadyExists,
  EACCES: PermissionDenied,
  EPERM: PermissionDenied,
  EADDRINUSE: AddrInUse,
  ENOTDIR: NotADirectory,
};

function translated(error) {
  const Mapped = error?.code === "EADDRNOTAVAIL"
    ? AddrNotAvailable
    : ERROR_FOR_CODE[error?.code];
  if (Mapped === undefined) return error;
  const next = new Mapped(error.message);
  next.cause = error;
  next.code = error.code;
  return next;
}

function guarded(fn) {
  return (...args) => {
    try {
      const out = fn(...args);
      return out instanceof Promise
        ? out.catch((e) => {
          throw translated(e);
        })
        : out;
    } catch (error) {
      throw translated(error);
    }
  };
}

function infoOf(s) {
  return {
    isFile: s.isFile(),
    isDirectory: s.isDirectory(),
    isSymlink: s.isSymbolicLink(),
    size: s.size,
    mtime: s.mtime,
    atime: s.atime,
    birthtime: s.birthtime,
    mode: s.mode,
    uid: s.uid,
    gid: s.gid,
    ino: s.ino,
    dev: s.dev,
    nlink: s.nlink,
  };
}

function entryOf(d) {
  return {
    name: d.name,
    isFile: d.isFile(),
    isDirectory: d.isDirectory(),
    isSymlink: d.isSymbolicLink(),
  };
}

function writeFlags(options) {
  if (options?.append) return "a";
  if (options?.create === false) return "r+";
  if (options?.createNew) return "wx";
  return "w";
}

function writeOptions(options) {
  return { flag: writeFlags(options), mode: options?.mode };
}

function streamFor(spec, fd) {
  if (spec === "inherit") return "inherit";
  if (spec === "null") return "ignore";
  if (fd === 0 && spec === undefined) return "inherit";
  return "pipe";
}

function commandEnv(options) {
  const base = options.clearEnv ? {} : { ...process.env };
  return { ...base, ...(options.env ?? {}) };
}

class ChildProcess {
  #child;
  #status;
  #closed;
  constructor(child) {
    this.#child = child;
    this.pid = child.pid;
    this.stdin = child.stdin === null ? undefined : Writable.toWeb(child.stdin);
    this.stdout = child.stdout === null ? undefined : toWeb(child.stdout);
    this.stderr = child.stderr === null ? undefined : toWeb(child.stderr);
    this.#status = new Promise((resolve) => {
      child.on(
        "exit",
        (code, signal) =>
          resolve({ success: code === 0, code: code ?? 1, signal }),
      );
      child.on(
        "error",
        () => resolve({ success: false, code: 1, signal: null }),
      );
    });
    this.#closed = new Promise((resolve) => {
      child.on("close", () => resolve());
      child.on("error", () => resolve());
    });
    this.collected = { stdout: [], stderr: [] };
    for (const name of ["stdout", "stderr"]) {
      child[name]?.on("data", (chunk) => this.collected[name].push(chunk));
    }
  }
  get status() {
    return this.#status;
  }
  kill(signal = "SIGTERM") {
    this.#child.kill(signal);
  }
  async output() {
    const status = await this.#status;
    await this.#closed;
    return {
      ...status,
      stdout: new Uint8Array(Buffer.concat(this.collected.stdout)),
      stderr: new Uint8Array(Buffer.concat(this.collected.stderr)),
    };
  }
  ref() {}
  unref() {
    this.#child.unref();
  }
}

function toWeb(readable) {
  let finished = false;
  return new ReadableStream({
    start(controller) {
      readable.on("data", (chunk) => {
        if (!finished) controller.enqueue(new Uint8Array(chunk));
      });
      readable.on("end", () => {
        if (finished) return;
        finished = true;
        controller.close();
      });
      readable.on("error", (error) => {
        if (finished) return;
        finished = true;
        controller.error(error);
      });
    },
    cancel() {
      finished = true;
      readable.destroy();
    },
  });
}

const DENO_RUN_FLAGS_WITH_VALUE = new Set(["--config", "-c"]);
const registerUrl = new URL("./register.mjs", import.meta.url).href;

function nodeArgsForDenoRun(args) {
  const rest = args.slice(1);
  const script = [];
  let index = 0;
  while (index < rest.length && rest[index].startsWith("-")) {
    index += DENO_RUN_FLAGS_WITH_VALUE.has(rest[index]) ? 2 : 1;
  }
  script.push(...rest.slice(index));
  return [
    "--experimental-transform-types",
    "--no-warnings",
    "--import",
    registerUrl,
    ...script,
  ];
}

const CACHE_DIRECTORY_REPORT =
  "console.log(JSON.stringify({denoDir:require('node:os').tmpdir()}))";

function nodeCommand(command, options) {
  const args = options.args ?? [];
  if (command === process.execPath && args[0] === "info") {
    return {
      command,
      options: { ...options, args: ["-e", CACHE_DIRECTORY_REPORT] },
    };
  }
  if (command !== process.execPath || args[0] !== "run") {
    return { command, options };
  }
  return {
    command,
    options: {
      ...options,
      args: nodeArgsForDenoRun(args),
      env: {
        ...options.env,
        BAKERY_ROOT: process.env.BAKERY_ROOT ?? process.cwd(),
      },
    },
  };
}

function tempFilePath(options) {
  const name = (options?.prefix ?? "tmp-") + randomBytes(4).toString("hex") +
    (options?.suffix ?? "");
  return join(options?.dir ?? tmpdir(), name);
}

function assertMayRun(command) {
  const refusal = spawnRefusal(command);
  if (refusal !== undefined) throw new NotCapable(refusal);
}

function standardStream(name) {
  const write = (bytes) =>
    new Promise((resolve, reject) => {
      process[name].write(
        bytes,
        (error) => error ? reject(error) : resolve(bytes.length),
      );
    });
  let writable;
  return {
    write,
    get writable() {
      writable ??= new WritableStream({
        write: async (chunk) => {
          await write(chunk);
        },
      });
      return writable;
    },
  };
}

class Command {
  constructor(command, options = {}) {
    const lowered = nodeCommand(command, options);
    this.command = lowered.command;
    this.options = lowered.options;
  }
  #spawn() {
    const { options } = this;
    return spawn(this.command, options.args ?? [], {
      cwd: options.cwd,
      env: commandEnv(options),
      stdio: [
        streamFor(options.stdin, 0),
        streamFor(options.stdout, 1),
        streamFor(options.stderr, 2),
      ],
      signal: options.signal,
    });
  }
  #spawnChecked() {
    assertMayRun(this.command);
    const child = this.#spawn();
    child.on("error", () => {});
    if (child.pid === undefined) {
      throw new NotFound(
        `No such file or directory (os error 2): ${this.command}`,
      );
    }
    return child;
  }
  spawn() {
    return new ChildProcess(this.#spawnChecked());
  }
  async output() {
    return await new ChildProcess(this.#spawnChecked()).output();
  }
  outputSync() {
    assertMayRun(this.command);
    const { options } = this;
    const result = spawnSync(this.command, options.args ?? [], {
      cwd: options.cwd,
      env: commandEnv(options),
      input: options.stdin === "piped" ? "" : undefined,
    });
    return {
      success: result.status === 0,
      code: result.status ?? 1,
      signal: result.signal,
      stdout: new Uint8Array(result.stdout ?? []),
      stderr: new Uint8Array(result.stderr ?? []),
    };
  }
}

function normalizedTest(a, b, c) {
  if (typeof a === "object") return a;
  if (typeof a === "function") return { name: a.name, fn: a };
  if (typeof b === "function") return { name: a, fn: b };
  return { ...b, name: a, fn: c };
}

function context(t) {
  return {
    name: t.name,
    step: async (nameOrDefinition, maybeFn) => {
      const definition = normalizedTest(nameOrDefinition, maybeFn);
      await t.test(
        definition.name,
        { skip: definition.ignore === true },
        async () => {
          await definition.fn(context(t));
        },
      );
      return true;
    },
  };
}

let holdsUntilLoaded = false;
function holdRunUntilModuleLoads() {
  if (holdsUntilLoaded || process.argv[1] === undefined) return;
  holdsUntilLoaded = true;
  const entry = pathToFileURL(fs.realpathSync(process.argv[1])).href;
  before(async () => {
    await import(entry);
  });
}

function denoTest(a, b, c) {
  const definition = normalizedTest(a, b, c);
  holdRunUntilModuleLoads();
  test(definition.name, {
    skip: definition.ignore === true,
    only: definition.only === true,
  }, async (t) => {
    await definition.fn(context(t));
  });
}
denoTest.ignore = (a, b, c) =>
  denoTest({ ...normalizedTest(a, b, c), ignore: true });
denoTest.only = (a, b, c) =>
  denoTest({ ...normalizedTest(a, b, c), only: true });

const env = {
  get: (name) => process.env[name],
  set: (name, value) => {
    process.env[name] = value;
  },
  delete: (name) => {
    delete process.env[name];
  },
  has: (name) => name in process.env,
  toObject: () => ({ ...process.env }),
};

const Deno = {
  test: denoTest,
  env,
  args: process.argv.slice(2),
  pid: process.pid,
  build: {
    os: platform() === "win32" ? "windows" : platform(),
    arch: arch() === "x64" ? "x86_64" : arch(),
  },
  errors: {
    NotFound,
    AlreadyExists,
    PermissionDenied,
    NotCapable,
    AddrInUse,
    NotADirectory,
  },
  Command,
  stdout: standardStream("stdout"),
  stderr: standardStream("stderr"),
  cwd: () => process.cwd(),
  chdir: (path) => process.chdir(path),
  uid: () => process.getuid?.() ?? null,
  gid: () => process.getgid?.() ?? null,
  execPath: () => process.execPath,
  exit: (code) => process.exit(code),
  kill: (pid, signal = "SIGTERM") => process.kill(pid, signal),
  hostname: () => fs.readFileSync("/etc/hostname", "utf8").trim(),
  readTextFile: guarded((path, options) => fsp.readFile(path, "utf8", options)),
  readTextFileSync: guarded((path) => fs.readFileSync(path, "utf8")),
  readFile: guarded(async (path) => new Uint8Array(await fsp.readFile(path))),
  readFileSync: guarded((path) => new Uint8Array(fs.readFileSync(path))),
  writeTextFile: guarded((path, data, options) =>
    fsp.writeFile(path, data, writeOptions(options))
  ),
  writeTextFileSync: guarded((path, data, options) =>
    fs.writeFileSync(path, data, writeOptions(options))
  ),
  writeFile: guarded((path, data, options) =>
    fsp.writeFile(path, data, writeOptions(options))
  ),
  writeFileSync: guarded((path, data, options) =>
    fs.writeFileSync(path, data, writeOptions(options))
  ),
  mkdir: guarded((path, options) => fsp.mkdir(path, options)),
  mkdirSync: guarded((path, options) => fs.mkdirSync(path, options)),
  remove: guarded(async (path, options) => {
    if (options?.recursive === true) {
      return await fsp.rm(path, { recursive: true, force: false });
    }
    const info = await fsp.lstat(path);
    return info.isDirectory() ? await fsp.rmdir(path) : await fsp.unlink(path);
  }),
  removeSync: guarded((path, options) => {
    if (options?.recursive === true) {
      return fs.rmSync(path, { recursive: true, force: false });
    }
    return fs.lstatSync(path).isDirectory()
      ? fs.rmdirSync(path)
      : fs.unlinkSync(path);
  }),
  rename: guarded((from, to) => fsp.rename(from, to)),
  renameSync: guarded((from, to) => fs.renameSync(from, to)),
  copyFile: guarded((from, to) => fsp.copyFile(from, to)),
  copyFileSync: guarded((from, to) => fs.copyFileSync(from, to)),
  chmod: guarded((path, mode) => fsp.chmod(path, mode)),
  chmodSync: guarded((path, mode) => fs.chmodSync(path, mode)),
  symlink: guarded((target, path) => fsp.symlink(target, path)),
  symlinkSync: guarded((target, path) => fs.symlinkSync(target, path)),
  link: guarded((from, to) => fsp.link(from, to)),
  linkSync: guarded((from, to) => fs.linkSync(from, to)),
  utime: guarded((path, atime, mtime) => fsp.utimes(path, atime, mtime)),
  realPath: guarded((path) => fsp.realpath(path)),
  realPathSync: guarded((path) => fs.realpathSync(path)),
  stat: guarded(async (path) => infoOf(await statAsync(path))),
  statSync: guarded((path) => infoOf(fs.statSync(path))),
  lstat: guarded(async (path) => infoOf(await fsp.lstat(path))),
  lstatSync: guarded((path) => infoOf(fs.lstatSync(path))),
  readDir: (path) =>
    (async function* () {
      let entries;
      try {
        entries = await readdir(path, { withFileTypes: true });
      } catch (error) {
        throw translated(error);
      }
      for (const entry of entries) yield entryOf(entry);
    })(),
  readDirSync: (path) =>
    (function* () {
      let entries;
      try {
        entries = fs.readdirSync(path, { withFileTypes: true });
      } catch (error) {
        throw translated(error);
      }
      for (const entry of entries) yield entryOf(entry);
    })(),
  makeTempDir: guarded((options) =>
    fsp.mkdtemp(join(options?.dir ?? tmpdir(), options?.prefix ?? "tmp-"))
  ),
  makeTempDirSync: guarded((options) =>
    fs.mkdtempSync(join(options?.dir ?? tmpdir(), options?.prefix ?? "tmp-"))
  ),
  makeTempFile: guarded(async (options) => {
    const path = tempFilePath(options);
    await fsp.writeFile(path, "", { flag: "wx", mode: 0o600 });
    return path;
  }),
  makeTempFileSync: guarded((options) => {
    const path = tempFilePath(options);
    fs.writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    return path;
  }),
  permissions: {
    querySync: (descriptor) => ({ state: permissionState(descriptor) }),
    query: (descriptor) =>
      Promise.resolve({ state: permissionState(descriptor) }),
  },
};

for (
  const name of [
    "makeTempDir",
    "makeTempDirSync",
    "makeTempFile",
    "makeTempFileSync",
  ]
) {
  Object.defineProperty(Deno[name], "name", { value: name });
}

globalThis.Deno = Deno;

class BadResource extends Error {}
class NotSupported extends Error {}
class AddrNotAvailable extends Error {}
class BrokenPipe extends Error {}
class InvalidData extends Error {}
class UnexpectedEof extends Error {}
class TimedOut extends Error {}
class Busy extends Error {}
class Interrupted extends Error {}
class ConnectionRefused extends Error {}

Object.assign(Deno.errors, {
  BadResource,
  NotSupported,
  AddrNotAvailable,
  BrokenPipe,
  InvalidData,
  UnexpectedEof,
  TimedOut,
  Busy,
  Interrupted,
  ConnectionRefused,
});

function openFlags(options) {
  const read = options?.read ?? !(options?.write || options?.append);
  const write = options?.write === true || options?.append === true;
  let flags = read && write
    ? fs.constants.O_RDWR
    : write
    ? fs.constants.O_WRONLY
    : fs.constants.O_RDONLY;
  if (options?.append) flags |= fs.constants.O_APPEND;
  if (options?.truncate) flags |= fs.constants.O_TRUNC;
  if (options?.createNew) flags |= fs.constants.O_CREAT | fs.constants.O_EXCL;
  else if (options?.create) flags |= fs.constants.O_CREAT;
  return flags;
}

class FileLockTable {
  #held = new Map();
  #waiters = new Map();
  #canGrant(entry, exclusive) {
    if (entry === undefined || entry.holders.size === 0) return true;
    return !exclusive && !entry.exclusive;
  }
  #grant(key, owner, exclusive) {
    const entry = this.#held.get(key) ??
      { exclusive: false, holders: new Set() };
    entry.exclusive = exclusive;
    entry.holders.add(owner);
    this.#held.set(key, entry);
  }
  tryAcquire(key, owner, exclusive) {
    const entry = this.#held.get(key);
    if (entry?.holders.size === 1 && entry.holders.has(owner)) {
      entry.exclusive = exclusive;
      return true;
    }
    if (!this.#canGrant(entry, exclusive)) return false;
    this.#grant(key, owner, exclusive);
    return true;
  }
  acquire(key, owner, exclusive) {
    if (this.tryAcquire(key, owner, exclusive)) return Promise.resolve();
    return new Promise((resolve) => {
      const queue = this.#waiters.get(key) ?? [];
      queue.push({ owner, exclusive, resolve });
      this.#waiters.set(key, queue);
    });
  }
  release(key, owner) {
    const entry = this.#held.get(key);
    if (entry === undefined || !entry.holders.delete(owner)) return;
    if (entry.holders.size === 0) this.#held.delete(key);
    const queue = this.#waiters.get(key) ?? [];
    while (
      queue.length > 0 &&
      this.tryAcquire(key, queue[0].owner, queue[0].exclusive)
    ) {
      queue.shift().resolve();
    }
    if (queue.length === 0) this.#waiters.delete(key);
  }
  releaseAll(owner) {
    for (const [key, queue] of this.#waiters) {
      this.#waiters.set(key, queue.filter((waiter) => waiter.owner !== owner));
    }
    for (const key of [...this.#held.keys()]) this.release(key, owner);
  }
}

const FILE_LOCKS = new FileLockTable();

class FsFile {
  #handle;
  #position = null;
  constructor(handle) {
    this.#handle = handle;
  }
  async read(buffer) {
    const { bytesRead } = await this.#handle.read(
      buffer,
      0,
      buffer.length,
      this.#position,
    );
    if (this.#position !== null) this.#position += bytesRead;
    return bytesRead === 0 ? null : bytesRead;
  }
  readSync(buffer) {
    const bytesRead = fs.readSync(
      this.#handle.fd,
      buffer,
      0,
      buffer.length,
      this.#position,
    );
    if (this.#position !== null) this.#position += bytesRead;
    return bytesRead === 0 ? null : bytesRead;
  }
  async write(data) {
    const { bytesWritten } = await this.#handle.write(
      data,
      0,
      data.length,
      this.#position,
    );
    if (this.#position !== null) this.#position += bytesWritten;
    return bytesWritten;
  }
  writeSync(data) {
    const bytesWritten = fs.writeSync(
      this.#handle.fd,
      data,
      0,
      data.length,
      this.#position,
    );
    if (this.#position !== null) this.#position += bytesWritten;
    return bytesWritten;
  }
  async seek(offset, whence) {
    const base = whence === 0
      ? 0
      : whence === 1
      ? this.#position ?? 0
      : (await this.#handle.stat()).size;
    this.#position = base + Number(offset);
    return this.#position;
  }
  async stat() {
    return infoOf(await this.#handle.stat());
  }
  statSync() {
    return infoOf(fs.fstatSync(this.#handle.fd));
  }
  truncate(length) {
    return this.#handle.truncate(length ?? 0);
  }
  truncateSync(length) {
    fs.ftruncateSync(this.#handle.fd, length ?? 0);
  }
  sync() {
    return this.#handle.sync();
  }
  syncSync() {
    fs.fsyncSync(this.#handle.fd);
  }
  syncData() {
    return this.#handle.datasync();
  }
  syncDataSync() {
    fs.fdatasyncSync(this.#handle.fd);
  }
  async lock(exclusive = false) {
    await this.#locks.acquire(await this.#identity(), this, exclusive);
  }
  async tryLock(exclusive = false) {
    return this.#locks.tryAcquire(await this.#identity(), this, exclusive);
  }
  async unlock() {
    this.#locks.release(await this.#identity(), this);
  }
  lockSync(exclusive = false) {
    if (!this.#locks.tryAcquire(this.#identitySync(), this, exclusive)) {
      throw new Deno.errors.Busy("file is locked");
    }
  }
  tryLockSync(exclusive = false) {
    return this.#locks.tryAcquire(this.#identitySync(), this, exclusive);
  }
  unlockSync() {
    this.#locks.release(this.#identitySync(), this);
  }
  async #identity() {
    const { dev, ino } = await this.#handle.stat();
    return dev + ":" + ino;
  }
  #identitySync() {
    const { dev, ino } = fs.fstatSync(this.#handle.fd);
    return dev + ":" + ino;
  }
  #locks = FILE_LOCKS;
  get readable() {
    return this.#handle.readableWebStream();
  }
  get writable() {
    return toWritable(this.#handle);
  }
  close() {
    FILE_LOCKS.releaseAll(this);
    this.#handle.close().catch(() => {});
  }
  [Symbol.dispose]() {
    this.close();
  }
}

function toWritable(handle) {
  return new WritableStream({
    write: (chunk) => handle.write(chunk).then(() => {}),
  });
}

Deno.FsFile = FsFile;
Deno.SeekMode = { Start: 0, Current: 1, End: 2 };
Deno.open = guarded(async (path, options) =>
  new FsFile(await fsp.open(path, openFlags(options), options?.mode ?? 0o666))
);
Deno.openSync = guarded((path, options) => {
  const fd = fs.openSync(path, openFlags(options), options?.mode ?? 0o666);
  return new FsFile({
    fd,
    close: () => Promise.resolve(fs.closeSync(fd)),
    read: (buffer, offset, length, position) =>
      Promise.resolve({
        bytesRead: fs.readSync(fd, buffer, offset, length, position),
      }),
    write: (data) => Promise.resolve({ bytesWritten: fs.writeSync(fd, data) }),
    stat: () => Promise.resolve(fs.fstatSync(fd)),
    truncate: (length) => Promise.resolve(fs.ftruncateSync(fd, length)),
    sync: () => Promise.resolve(fs.fsyncSync(fd)),
    datasync: () => Promise.resolve(fs.fdatasyncSync(fd)),
  });
});

Deno.serve ??= (...args) => {
  try {
    return serve(...args);
  } catch (error) {
    throw translated(error);
  }
};
Deno.listen ??= (options) => {
  try {
    return listen(options);
  } catch (error) {
    throw translated(error);
  }
};
Deno.connect ??= connect;
Deno.connectTls ??= connectTls;
Deno.upgradeWebSocket ??= upgradeWebSocket;
Deno.readLink ??= (path) => fsp.readlink(path);
Deno.utimeSync ??= (path, atime, mtime) => fs.utimesSync(path, atime, mtime);
Deno.resolveDns ??= (name, type) => resolveName(name, type);
Deno.inspect ??= (value, options) => inspect(value, options);
Deno.version ??= { deno: "2.0.0", v8: process.versions.v8, typescript: "5" };
Deno.ppid ??= process.ppid;
Deno.memoryUsage ??= () => {
  const usage = process.memoryUsage();
  return {
    rss: usage.rss,
    heapTotal: usage.heapTotal,
    heapUsed: usage.heapUsed,
    external: usage.external,
  };
};
Deno.addSignalListener ??= (signal, handler) => process.on(signal, handler);
Deno.removeSignalListener ??= (signal, handler) => process.off(signal, handler);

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

class DenoRequest extends NativeRequest {
  constructor(input, init) {
    super(input, withDuplex(init));
  }

  static [Symbol.hasInstance](value) {
    return value instanceof NativeRequest;
  }
}

globalThis.Request = DenoRequest;
globalThis.fetch = (input, init) => nativeFetch(input, withDuplex(init));

globalThis.sessionStorage ??= new MemoryStorage();
globalThis.localStorage ??= new MemoryStorage();
