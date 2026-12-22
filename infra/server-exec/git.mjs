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
const BRANCH_REF_PREFIX = "refs/heads/";
const BRANCH_FORBIDDEN = /[ ~^:?*[\\]/;
const MAX_BRANCH_LENGTH = 250;
export const COMMIT_SHA = /^[0-9a-f]{40}$/;
export const CANDIDATE_REF = "refs/bakery/candidate";
const PUSH_DIRECTORY = /\/bakery-push-[A-Za-z0-9._+-]+\/repository\.git$/;
const BUNDLE_FILE = "run.bundle";
export const BASE_BUNDLE_FILE = "base.bundle";
export const BASE_BUNDLE_BYTES = 268435456;
const MAX_TOKEN_BYTES = 1024;
const TOKEN_CHARACTERS = /^[\x21-\x7e]+$/;
export const PUSH_TOKEN_VARIABLE = "BAKERY_PUSH_TOKEN";
export const READ_HEADER = "read-header";
const CREDENTIAL_HELPER =
  `credential.helper=!f() { echo username=x-access-token; echo "password=$${PUSH_TOKEN_VARIABLE}"; }; f`;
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

function localGit(directory, gitArguments, protocols = "") {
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
      "-c",
      "pack.threads=1",
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      ...gitArguments,
    ],
    env: environment(protocols),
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

function withReadHeader(plan) {
  return { ...plan, token: READ_HEADER };
}

export function readHeaderEnvironment(token) {
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${
      Buffer.from(`x-access-token:${token}`).toString("base64")
    }`,
  };
}

function authenticated(plan) {
  return { ...plan, token: PUSH_TOKEN_VARIABLE };
}

function authenticatedRemoteGit(directory, remote, gitArguments) {
  return authenticated(
    remoteGit(directory, remote, UNLIMITED_FILES, [
      "-c",
      CREDENTIAL_HELPER,
      ...gitArguments,
    ]),
  );
}

function checkCommitSha(value) {
  if (!COMMIT_SHA.test(value)) refuse();
}

export function isBranchName(name) {
  return name.length > 0 && name.length <= MAX_BRANCH_LENGTH &&
    name !== "@" && !name.startsWith("-") && !name.endsWith(".") &&
    !hasControlCharacter(name) && !BRANCH_FORBIDDEN.test(name) &&
    !name.includes("..") && !name.includes("@{") &&
    name.split("/").every((part) =>
      part !== "" && !part.startsWith(".") && !part.endsWith(".lock")
    );
}

export function isBranchRef(ref) {
  return ref.startsWith(BRANCH_REF_PREFIX) &&
    isBranchName(ref.slice(BRANCH_REF_PREFIX.length));
}

function checkBranchRef(ref) {
  if (!isBranchRef(ref)) refuse();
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
      if (
        !isObjectId(operands[0]) && operands[0] !== "FETCH_HEAD" &&
        operands[0] !== CANDIDATE_REF
      ) {
        refuse();
      }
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
      return withReadHeader(remoteGit(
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
      ));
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
    case "fetch-base": {
      requireCount(operands, (n) => n === 3);
      const [url, pin, sha] = operands;
      const remote = checkedRemote(url, pin);
      checkCommitSha(sha);
      return withReadHeader(remoteGit(
        directory,
        remote,
        `${BASE_BUNDLE_BYTES}:${BASE_BUNDLE_BYTES}`,
        ["fetch", "--no-tags", "--depth=1", "--", url, sha],
      ));
    }
    case "bundle-base": {
      requireCount(operands, (n) => n === 0);
      const plan = localGit(directory, [
        "bundle",
        "create",
        "--quiet",
        `${directory}/${BASE_BUNDLE_FILE}`,
        "FETCH_HEAD",
      ]);
      return {
        ...plan,
        args: [`--fsize=${BASE_BUNDLE_BYTES}:${BASE_BUNDLE_BYTES}`, ...plan.args],
      };
    }
    case "bundle-heads":
      requireCount(operands, (n) => n === 0);
      return localGit(directory, [
        "bundle",
        "list-heads",
        `${directory}/${BUNDLE_FILE}`,
      ]);
    case "fetch-bundle":
      requireCount(operands, (n) => n === 0);
      return localGit(directory, [
        "fetch",
        "--quiet",
        "--no-tags",
        "--",
        `${directory}/${BUNDLE_FILE}`,
        `+${CANDIDATE_REF}:${CANDIDATE_REF}`,
      ], "file");
    case "ls-remote-auth": {
      requireCount(operands, (n) => n === 3);
      const [url, pin, ref] = operands;
      const remote = checkedRemote(url, pin);
      checkBranchRef(ref);
      return authenticatedRemoteGit(directory, remote, [
        "ls-remote",
        "--",
        url,
        ref,
      ]);
    }
    case "fetch-auth": {
      requireCount(operands, (n) => n === 3);
      const [url, pin, sha] = operands;
      const remote = checkedRemote(url, pin);
      checkCommitSha(sha);
      return authenticatedRemoteGit(directory, remote, [
        "fetch",
        "--quiet",
        "--no-tags",
        "--depth=1",
        "--",
        url,
        sha,
      ]);
    }
    case "push-auth": {
      requireCount(operands, (n) => n === 4);
      if (!PUSH_DIRECTORY.test(directory)) refuse();
      const [url, pin, sha, branch] = operands;
      const remote = checkedRemote(url, pin);
      checkCommitSha(sha);
      const ref = `refs/heads/${branch}`;
      checkBranchRef(ref);
      return authenticatedRemoteGit(directory, remote, [
        "push",
        "--quiet",
        "--no-verify",
        "--",
        url,
        `${sha}:${ref}`,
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

export function withToken(plan, input) {
  if (Buffer.byteLength(input) > MAX_TOKEN_BYTES + 1) return { refused: REFUSED };
  const token = input.endsWith("\n") ? input.slice(0, -1) : input;
  if (!TOKEN_CHARACTERS.test(token)) return { refused: REFUSED };
  const { token: variable, ...rest } = plan;
  if (variable === READ_HEADER) {
    return { ...rest, env: { ...plan.env, ...readHeaderEnvironment(token) } };
  }
  return { ...rest, env: { ...plan.env, [variable]: token } };
}

async function readToken() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_TOKEN_BYTES + 1) return "";
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("latin1");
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

function execChild({ command, args, env }, stdin = "inherit") {
  const child = spawn(command, args, {
    env,
    stdio: [stdin, "inherit", "inherit"],
  });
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
  if ("token" in plan) {
    const ready = withToken(plan, await readToken());
    if ("refused" in ready) process.exit(ready.refused);
    execChild(ready, "ignore");
  } else {
    execChild(plan);
  }
}
