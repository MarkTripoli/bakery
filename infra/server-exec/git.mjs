#!/usr/bin/env node
import { spawn } from "node:child_process";
import { constants } from "node:os";
import process from "node:process";

export const REFUSED = 64;
export const LOCAL_ADDRESS_SPACE_BYTES = 268435456;
export const MAX_FETCH_BLOBS = 257;
export const REMOTE_DEADLINE_SECONDS = 120;
export const SNAPSHOT_BLOB_BYTES = 1048577;
export const SNAPSHOT_PACK_BYTES = 268435456;

const UNLIMITED_FILES = "unlimited:unlimited";
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const OBJECT_TYPES = new Set(["blob", "tree", "commit", "tag"]);
const PLAIN_DIRECTORY = /^\/[A-Za-z0-9._/+-]*$/;
const DOT_SEGMENT = /\/\.\/|\/\.\.\/|\/\.$|\/\.\.$/;
const HTTPS_HOST = /^https:\/\/[A-Za-z0-9]/;
const HTTPS_BRACKETED = /^https:\/\/\[[0-9A-Fa-f:.]*\]\/.*$/s;
const LOOPBACK_HTTP = /^http:\/\/127\.0\.0\.1:[0-9].*\/.*$/s;
const AUTHORITY_CHARACTERS = /^[\]A-Za-z0-9._:[-]*$/;
const BRACKETED_WITH_PORT = /^\[.*\]:.*$/s;
const HOST_WITH_PORT = /^[^[].*:.*$/s;
const PIN_ADDRESS = /^[0-9A-Fa-f.:[\]]+$/;
const REVISION = /^[A-Za-z0-9._/-]+$/;
const TREE_PATH_REFUSED =
  /^$|^-|^\/|^\.\/|^\.\.\/|\/\.\/|\/\.\.\/|\/\.$|\/\.\.$/;

class Refusal extends Error {}

function hasControlCharacter(value) {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

function refuse() {
  throw new Refusal();
}

function requireCount(operands, ok) {
  if (!ok(operands.length)) refuse();
}

function isObjectId(value) {
  return OBJECT_ID.test(value);
}

export function environment(protocols) {
  return {
    PATH: "/usr/bin:/bin",
    HOME: "/nonexistent",
    XDG_CONFIG_HOME: "/nonexistent",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/bin/false",
    SSH_ASKPASS: "/bin/false",
    GCM_INTERACTIVE: "never",
    GIT_PROTOCOL_FROM_USER: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: protocols,
  };
}

function localGit(directory, gitArguments) {
  const limit = `${LOCAL_ADDRESS_SPACE_BYTES}:${LOCAL_ADDRESS_SPACE_BYTES}`;
  return {
    command: "/usr/bin/prlimit",
    args: [
      `--as=${limit}`,
      "--",
      "/usr/bin/git",
      `--git-dir=${directory}`,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "protocol.allow=never",
      ...gitArguments,
    ],
    env: environment(""),
  };
}

function remoteGit(directory, remote, fileLimit, gitArguments) {
  return {
    command: "/usr/bin/timeout",
    args: [
      "--kill-after=5",
      String(REMOTE_DEADLINE_SECONDS),
      "/usr/bin/prlimit",
      `--fsize=${fileLimit}`,
      "--",
      "/usr/bin/git",
      `--git-dir=${directory}`,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "credential.helper=",
      "-c",
      "core.askPass=",
      "-c",
      "http.followRedirects=false",
      "-c",
      "protocol.version=2",
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      "-c",
      `http.curloptResolve=${remote.pin}`,
      ...gitArguments,
    ],
    env: environment(remote.protocols),
  };
}

function allowedProtocols(url) {
  if (url.includes(" ") || hasControlCharacter(url)) refuse();
  if (HTTPS_HOST.test(url) || HTTPS_BRACKETED.test(url)) return "https";
  if (LOOPBACK_HTTP.test(url)) return "https:http";
  return refuse();
}

function pinnedAuthority(url) {
  const schemeEnd = url.indexOf("://");
  const rest = schemeEnd === -1 ? url : url.slice(schemeEnd + 3);
  const slash = rest.indexOf("/");
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  if (!AUTHORITY_CHARACTERS.test(authority)) refuse();
  if (authority.endsWith("]")) return `${authority}:443`;
  if (BRACKETED_WITH_PORT.test(authority) || HOST_WITH_PORT.test(authority)) {
    return authority;
  }
  if (authority.startsWith("[")) refuse();
  return `${authority}:443`;
}

function checkedRemote(url, pin) {
  const protocols = allowedProtocols(url);
  const authority = pinnedAuthority(url);
  if (!pin.startsWith(`${authority}:`)) refuse();
  const address = pin.slice(authority.length + 1);
  if (!PIN_ADDRESS.test(address)) refuse();
  return { protocols, pin };
}

function checkRevision(revision) {
  if (!REVISION.test(revision) || revision.startsWith("-")) refuse();
  if (revision.includes("..")) refuse();
}

function checkSnapshotRevision(revision) {
  if (!revision.startsWith("refs/heads/")) refuse();
  if (!REVISION.test(revision) || revision.includes("..")) refuse();
  if (revision.endsWith("/") || revision.includes("//")) refuse();
}

function checkDirectory(directory) {
  if (!PLAIN_DIRECTORY.test(directory) || DOT_SEGMENT.test(directory)) {
    refuse();
  }
}

function operation(name, directory, operands) {
  switch (name) {
    case "cat-file-type":
      requireCount(operands, (n) => n === 1);
      if (!isObjectId(operands[0])) refuse();
      return localGit(directory, ["cat-file", "-t", operands[0]]);
    case "cat-file-size":
      requireCount(operands, (n) => n === 1);
      if (!isObjectId(operands[0])) refuse();
      return localGit(directory, ["cat-file", "-s", operands[0]]);
    case "cat-file":
      requireCount(operands, (n) => n === 2);
      if (!OBJECT_TYPES.has(operands[0]) || !isObjectId(operands[1])) refuse();
      return localGit(directory, ["cat-file", operands[0], operands[1]]);
    case "is-bare":
      requireCount(operands, (n) => n === 0);
      return localGit(directory, ["rev-parse", "--is-bare-repository"]);
    case "is-shallow":
      requireCount(operands, (n) => n === 0);
      return localGit(directory, ["rev-parse", "--is-shallow-repository"]);
    case "verify-commit":
      requireCount(operands, (n) => n === 1);
      if (!isObjectId(operands[0]) && operands[0] !== "FETCH_HEAD") refuse();
      return localGit(directory, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${operands[0]}^{commit}`,
      ]);
    case "hash-object":
      requireCount(operands, (n) => n === 1);
      if (!OBJECT_TYPES.has(operands[0])) refuse();
      return localGit(directory, [
        "hash-object",
        "-t",
        operands[0],
        "--stdin",
        "--no-filters",
      ]);
    case "init-bare":
      requireCount(operands, (n) => n === 0);
      return localGit(directory, ["init", "--bare", "--quiet"]);
    case "ls-tree": {
      requireCount(operands, (n) => n <= 1);
      const tree = ["ls-tree", "-r", "-z", "--full-tree", "FETCH_HEAD", "--"];
      if (operands.length === 0) return localGit(directory, tree);
      if (
        TREE_PATH_REFUSED.test(operands[0]) || hasControlCharacter(operands[0])
      ) {
        refuse();
      }
      return localGit(directory, [...tree, operands[0]]);
    }
    case "fetch": {
      requireCount(operands, (n) => n === 3);
      const [url, pin, revision] = operands;
      const remote = checkedRemote(url, pin);
      checkRevision(revision);
      return remoteGit(directory, remote, UNLIMITED_FILES, [
        "fetch",
        "--no-tags",
        "--depth=1",
        "--filter=blob:none",
        "--",
        url,
        revision,
      ]);
    }
    case "fetch-snapshot": {
      requireCount(operands, (n) => n === 3);
      const [url, pin, revision] = operands;
      const remote = checkedRemote(url, pin);
      checkSnapshotRevision(revision);
      return remoteGit(
        directory,
        remote,
        `${SNAPSHOT_PACK_BYTES}:${SNAPSHOT_PACK_BYTES}`,
        [
          "fetch",
          "--no-tags",
          "--depth=1",
          `--filter=blob:limit=${SNAPSHOT_BLOB_BYTES}`,
          "--",
          url,
          revision,
        ],
      );
    }
    case "ls-remote": {
      requireCount(operands, (n) => n === 3);
      const [url, pin, revision] = operands;
      const remote = checkedRemote(url, pin);
      checkRevision(revision);
      return remoteGit(directory, remote, UNLIMITED_FILES, [
        "ls-remote",
        "--",
        url,
        revision,
      ]);
    }
    case "fetch-blobs": {
      requireCount(operands, (n) => n >= 3 && n <= MAX_FETCH_BLOBS + 2);
      const [url, pin, ...objects] = operands;
      const remote = checkedRemote(url, pin);
      if (!objects.every(isObjectId)) refuse();
      return remoteGit(directory, remote, UNLIMITED_FILES, [
        "-c",
        "fetch.negotiationAlgorithm=noop",
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--filter=blob:none",
        "--",
        url,
        ...objects,
      ]);
    }
    default:
      return refuse();
  }
}

export function gitPlan(argv) {
  try {
    if (argv.length < 2) refuse();
    const [name, directory, ...operands] = argv;
    checkDirectory(directory);
    return operation(name, directory, operands);
  } catch (error) {
    if (error instanceof Refusal) return { refused: REFUSED };
    throw error;
  }
}

const SIGNAL_NUMBERS = constants.signals;

function exitLike(code, signal) {
  if (signal) {
    process.kill(process.pid, signal);
    process.exit(128 + (SIGNAL_NUMBERS[signal] ?? 0));
  }
  process.exit(code ?? 1);
}

const FORWARDED_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT"];

function execChild({ command, args, env }) {
  const child = spawn(command, args, { env, stdio: "inherit" });
  const forward = (signal) => child.kill(signal);
  for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);
  child.on("error", () => process.exit(127));
  child.on("exit", (code, signal) => {
    for (const name of FORWARDED_SIGNALS) process.off(name, forward);
    exitLike(code, signal);
  });
}

if (import.meta.main) {
  const plan = gitPlan(process.argv.slice(2));
  if ("refused" in plan) process.exit(plan.refused);
  execChild(plan);
}
