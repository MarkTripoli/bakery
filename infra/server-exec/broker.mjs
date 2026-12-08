#!/usr/bin/env node
import { spawn } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isCheckDirectory } from "./plugin-typecheck.mjs";
import { statArguments } from "./repository-ancestors.mjs";

export const FRAME_STDOUT = 1;
export const FRAME_STDERR = 2;
export const FRAME_EXIT = 3;
export const FRAME_REFUSED = 4;

export const REFUSED_REQUEST = "BROKER_REQUEST_INVALID";
export const REFUSED_LAUNCHER = "BROKER_LAUNCHER_UNKNOWN";
export const REFUSED_ARGUMENTS = "BROKER_ARGUMENTS_INVALID";
export const REFUSED_START = "BROKER_START_FAILED";

const MAX_HEADER_BYTES = 65536;
const MAX_ARGUMENT_BYTES = 4096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const GIT_DIRECTORY = /^\/[A-Za-z0-9._/+-]*$/;
const OBJECT_TYPES = new Set(["blob", "tree", "commit", "tag"]);
const RUNTIME_SECONDS = /^(?:[1-9]|1[0-9]|2[0-9]|30)$/;
const SPOOL = /^--spool-dir=\/[^\0]*$/;
const MAX_FETCH_BLOBS = 257;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const BUNDLE_REF = /^refs\/[A-Za-z0-9._/-]+$/;
const BRANCH_REF = /^refs\/heads\/[A-Za-z0-9._/-]+$/;
const BRANCH = /^(?!-)[A-Za-z0-9._/-]+$/;

const here = dirname(fileURLToPath(import.meta.url));
const SOCKET_MASK = 0o177;

export const LAUNCHERS = Object.freeze({
  git: join(here, "git.mjs"),
  "draft-systemd": join(here, "draft-systemd.mjs"),
  "artifact-probe": join(here, "artifact-probe.mjs"),
  "draft-worker": join(here, "..", "draft-worker", "launch.sh"),
  "repository-ancestors": join(here, "repository-ancestors.mjs"),
  "plugin-typecheck": join(here, "plugin-typecheck.mjs"),
});

function launcherCommand(launcher, args) {
  const path = LAUNCHERS[launcher];
  return path.endsWith(".mjs")
    ? [process.execPath, [path, ...args]]
    : [path, [...args]];
}

const remote = (operands) =>
  operands.length >= 2 && operands[0].length > 0 && operands[1].length > 0;

const GIT_OPERATIONS = {
  "cat-file-type": (o) => o.length === 1 && OBJECT_ID.test(o[0]),
  "cat-file-size": (o) => o.length === 1 && OBJECT_ID.test(o[0]),
  "cat-file": (o) =>
    o.length === 2 && OBJECT_TYPES.has(o[0]) && OBJECT_ID.test(o[1]),
  "is-bare": (o) => o.length === 0,
  "is-shallow": (o) => o.length === 0,
  "verify-commit": (o) =>
    o.length === 1 &&
    (OBJECT_ID.test(o[0]) || o[0] === "FETCH_HEAD" ||
      o[0] === "refs/bakery/candidate"),
  "hash-object": (o) => o.length === 1 && OBJECT_TYPES.has(o[0]),
  "init-bare": (o) => o.length === 0,
  "ls-tree": (o) => o.length <= 1,
  fetch: (o) => o.length === 3 && remote(o),
  "fetch-snapshot": (o) => o.length === 3 && remote(o),
  "ls-remote": (o) => o.length === 3 && remote(o),
  "fetch-blobs": (o) =>
    o.length >= 3 && o.length <= MAX_FETCH_BLOBS + 2 && remote(o) &&
    o.slice(2).every((object) => OBJECT_ID.test(object)),
  "bundle-heads": (o) => o.length === 0,
  "fetch-bundle": (o) => o.length === 1 && BUNDLE_REF.test(o[0]),
  "ls-remote-auth": (o) =>
    o.length === 3 && remote(o) && BRANCH_REF.test(o[2]),
  "fetch-auth": (o) => o.length === 3 && remote(o) && COMMIT_SHA.test(o[2]),
  "push-auth": (o) =>
    o.length === 4 && remote(o) && COMMIT_SHA.test(o[2]) && BRANCH.test(o[3]),
};

const DRAFT_UNIT_OPERATIONS = new Set([
  "kill",
  "stop",
  "reset-failed",
  "show-boundary",
  "show-private-users",
  "status",
  "journal",
]);

export function argumentsAllowed(launcher, args) {
  if (launcher === "git") {
    const [operation, directory, ...operands] = args;
    const check = Object.hasOwn(GIT_OPERATIONS, operation ?? "")
      ? GIT_OPERATIONS[operation]
      : undefined;
    return check !== undefined && directory !== undefined &&
      GIT_DIRECTORY.test(directory) && check(operands);
  }
  if (launcher === "draft-systemd") {
    const [operation, ...operands] = args;
    if (operation === "run") {
      return operands.length === 2 && UUID.test(operands[0]) &&
        RUNTIME_SECONDS.test(operands[1]);
    }
    if (operation === "manager-version") return operands.length === 0;
    return DRAFT_UNIT_OPERATIONS.has(operation) && operands.length === 1 &&
      UUID.test(operands[0]);
  }
  if (launcher === "repository-ancestors") {
    return statArguments(args) !== null;
  }
  if (launcher === "plugin-typecheck") {
    return args.length === 1 && isCheckDirectory(args[0]);
  }
  if (launcher === "draft-worker") {
    return args.length === 1 && UUID.test(args[0]);
  }
  if (launcher === "artifact-probe") {
    return (args.length === 1 || args.length === 2) && UUID.test(args[0]) &&
      (args.length === 1 || SPOOL.test(args[1]));
  }
  return false;
}

export function checkedRequest(value) {
  if (
    typeof value !== "object" || value === null || Array.isArray(value)
  ) return { refused: REFUSED_REQUEST };
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "args" || keys[1] !== "launcher") {
    return { refused: REFUSED_REQUEST };
  }
  const { launcher, args } = value;
  if (typeof launcher !== "string" || !Object.hasOwn(LAUNCHERS, launcher)) {
    return { refused: REFUSED_LAUNCHER };
  }
  if (
    !Array.isArray(args) ||
    !args.every((arg) =>
      typeof arg === "string" && !arg.includes("\0") &&
      Buffer.byteLength(arg) <= MAX_ARGUMENT_BYTES
    ) || !argumentsAllowed(launcher, args)
  ) return { refused: REFUSED_ARGUMENTS };
  return { launcher, args: [...args] };
}

export function frame(type, payload) {
  const body = typeof payload === "string" ? Buffer.from(payload) : payload;
  const head = Buffer.alloc(5);
  head.writeUInt8(type, 0);
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}

function childEnvironment(source) {
  const environment = { PATH: "/usr/bin:/bin", LC_ALL: "C" };
  for (const name of ["HOME", "XDG_RUNTIME_DIR"]) {
    if (typeof source[name] === "string" && source[name] !== "") {
      environment[name] = source[name];
    }
  }
  return environment;
}

function serve(socket, environment) {
  let header = Buffer.alloc(0);
  let child;
  const refuse = (code) => {
    socket.end(frame(FRAME_REFUSED, JSON.stringify({ refused: code })));
  };
  const onData = (chunk) => {
    header = Buffer.concat([header, chunk]);
    const end = header.indexOf(0x0a);
    if (end === -1) {
      if (header.length > MAX_HEADER_BYTES) {
        socket.off("data", onData);
        refuse(REFUSED_REQUEST);
      }
      return;
    }
    socket.off("data", onData);
    socket.pause();
    let parsed;
    try {
      parsed = JSON.parse(header.subarray(0, end).toString("utf8"));
    } catch {
      return refuse(REFUSED_REQUEST);
    }
    const request = checkedRequest(parsed);
    if ("refused" in request) return refuse(request.refused);
    start(request, header.subarray(end + 1));
  };
  const start = ({ launcher, args }, rest) => {
    try {
      const [command, commandArgs] = launcherCommand(launcher, args);
      child = spawn(command, commandArgs, {
        cwd: "/",
        env: environment,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch {
      return refuse(REFUSED_START);
    }
    child.stdin.on("error", () => {});
    if (rest.length > 0) child.stdin.write(rest);
    socket.pipe(child.stdin);
    socket.resume();
    child.stdout.on("data", (data) => socket.write(frame(FRAME_STDOUT, data)));
    child.stderr.on("data", (data) => socket.write(frame(FRAME_STDERR, data)));
    let streams = 2;
    let exit;
    const finish = () => {
      if (streams === 0 && exit !== undefined) {
        socket.end(frame(FRAME_EXIT, JSON.stringify(exit)));
      }
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.once("close", () => {
        streams -= 1;
        finish();
      });
    }
    child.once("error", () => {
      exit ??= { code: 127, signal: null };
      streams = 0;
      finish();
    });
    child.once("exit", (code, signal) => {
      exit = { code, signal };
      finish();
    });
  };
  socket.on("data", onData);
  socket.on("error", () => {});
  socket.once("close", () => {
    if (child?.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  });
}

export function startBroker(socketPath, environment) {
  return new Promise((resolve, reject) => {
    const server = createServer(
      { allowHalfOpen: true },
      (socket) => serve(socket, environment),
    );
    const previousMask = process.umask(SOCKET_MASK);
    server.once("error", (error) => {
      process.umask(previousMask);
      reject(error);
    });
    server.listen(socketPath, () => {
      process.umask(previousMask);
      resolve(server);
    });
  });
}

async function main() {
  const [socketPath] = process.argv.slice(2);
  if (socketPath === undefined || !socketPath.startsWith("/")) process.exit(64);
  try {
    realpathSync(dirname(socketPath));
  } catch {
    process.exit(70);
  }
  let server;
  try {
    server = await startBroker(socketPath, childEnvironment(process.env));
  } catch {
    process.exit(70);
  }
  const parent = process.ppid;
  const stop = () => {
    server.close();
    rmSync(socketPath, { force: true });
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, stop);
  }
  setInterval(() => {
    if (process.ppid !== parent) stop();
  }, 1000);
}

if (import.meta.main) await main();
