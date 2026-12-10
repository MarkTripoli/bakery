#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  accessSync,
  constants as fs,
  lstatSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const REFUSED = 64;
export const UNAVAILABLE = 69;
export const SOFTWARE = 70;

export const SELF_TEST_HOST = "1.1.1.1";
export const SELF_TEST_PORT = "443";
export const SELF_TEST_CANARY = ".bakery-probe-filesystem-self-test";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PARENT_NODE = /^\/.*\/node$/s;
const SPOOL_OPTION = "--spool-dir=";
const FRAME_PATH = /^.*"path":"([^"\\]*)".*$/;
const SYSTEMD_RUN = "/usr/bin/systemd-run";
const SYSTEMCTL = "/usr/bin/systemctl";

export const PROBE_UNIT_PROPERTIES = Object.freeze([
  "--property=MemoryMax=536870912",
  "--property=MemorySwapMax=0",
  "--property=TasksMax=32",
  "--property=CPUQuota=100%",
  "--property=RuntimeMaxSec=10s",
  "--property=TimeoutStopSec=100ms",
  "--property=KillMode=control-group",
  "--property=SendSIGKILL=yes",
  "--property=OOMPolicy=kill",
  "--property=PrivateNetwork=yes",
  "--property=RestrictAddressFamilies=AF_UNIX",
  "--property=ProtectSystem=strict",
  "--property=ProtectHome=read-only",
  "--property=PrivateDevices=yes",
  "--property=NoNewPrivileges=yes",
  "--property=LockPersonality=yes",
  "--property=RestrictSUIDSGID=yes",
  "--property=RemoveIPC=yes",
  "--property=TemporaryFileSystem=/tmp:ro",
  "--property=InaccessiblePaths=/var/tmp",
]);

class Exit extends Error {
  constructor(code) {
    super(String(code));
    this.code = code;
  }
}

function exit(code) {
  throw new Exit(code);
}

export const WORKER_MODULE_PATHS = Object.freeze([
  "apps/server/src/modules/knowledge",
  "apps/server/node_modules",
  "packages/contracts",
  "node_modules/.pnpm",
  "docs/technical-design/api-catalog.json",
]);

export function workerPermission(frame, repositoryRoot) {
  if (frame.includes('"selfTest":"network"')) return [];
  if (frame.includes('"selfTest":"filesystem"')) {
    return [`--allow-fs-write=${repositoryRoot}/${SELF_TEST_CANARY}`];
  }
  const paths = frame.split("\n").flatMap((line) => {
    const match = FRAME_PATH.exec(line);
    return match ? [match[1]] : [];
  });
  const path = paths.join("\n").replace(/\n+$/, "");
  if (path === "") return undefined;
  return [
    `--allow-fs-read=${path}`,
    ...(asksForThumbnail(frame) ? [CHILD_PROCESS_PERMISSION] : []),
  ];
}

export const CHILD_PROCESS_PERMISSION = "--allow-child-process";

function asksForThumbnail(frame) {
  try {
    const request = JSON.parse(frame);
    const asked = request?.thumbnail;
    return asked !== null && typeof asked === "object" &&
      typeof asked.edge === "number";
  } catch {
    return false;
  }
}

export function unitArguments({ unit, repositoryRoot, spoolDirectory }) {
  return [
    "--collect",
    "--user",
    "--pipe",
    "--wait",
    "--quiet",
    `--unit=${unit}`,
    `--property=WorkingDirectory=${repositoryRoot}`,
    ...PROBE_UNIT_PROPERTIES,
    ...(spoolDirectory === undefined
      ? []
      : [`--property=ReadOnlyPaths=${spoolDirectory}`]),
  ];
}

export function workerArguments({ node, repositoryRoot, permission, worker }) {
  return [
    node,
    "--permission",
    ...WORKER_MODULE_PATHS.map((path) =>
      `--allow-fs-read=${repositoryRoot}/${path}`
    ),
    ...permission,
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    worker,
  ];
}

function grantableSpool(argument, host) {
  if (!argument.startsWith(`${SPOOL_OPTION}/`)) exit(REFUSED);
  const spool = argument.slice(SPOOL_OPTION.length);
  const home = host.home() || "/nonexistent";
  for (const refused of ["/tmp/", "/var/tmp/", `${home}/`]) {
    if (spool.startsWith(refused)) exit(REFUSED);
  }
  if (!host.isDirectory(spool) || host.isSymbolicLink(spool)) exit(REFUSED);
  return spool;
}

export function artifactProbePlan(argv, host) {
  try {
    if (argv.length !== 1 && argv.length !== 2) exit(REFUSED);
    if (!UUID.test(argv[0])) exit(REFUSED);
    const unit = `bakery-artifact-probe-${argv[0]}`;
    const spoolDirectory = argv.length === 2
      ? grantableSpool(argv[1], host)
      : undefined;
    const uid = host.uid();
    if (!/^[0-9]+$/.test(String(uid ?? ""))) exit(SOFTWARE);
    const callerRuntime = host.runtimeDirectory();
    const runtimeDirectory = callerRuntime && host.isDirectory(callerRuntime) &&
        host.ownedByMe(callerRuntime)
      ? callerRuntime
      : `/run/user/${uid}`;
    const busPath = `${runtimeDirectory}/bus`;
    if (!host.executable(SYSTEMD_RUN) || !host.executable(SYSTEMCTL)) {
      exit(UNAVAILABLE);
    }
    if (!host.isSocket(busPath)) exit(UNAVAILABLE);
    const node = host.parentExecutable();
    if (node === undefined || !PARENT_NODE.test(node)) exit(SOFTWARE);
    const here = host.launcherDirectory();
    if (here === undefined) exit(SOFTWARE);
    const worker =
      `${here}/../../apps/server/src/modules/knowledge/probe-worker.ts`;
    if (!host.isFile(worker)) exit(SOFTWARE);
    const repositoryRoot = host.realPath(join(here, "..", ".."));
    if (repositoryRoot === undefined) exit(SOFTWARE);
    return {
      command: SYSTEMD_RUN,
      unitArguments: unitArguments({ unit, repositoryRoot, spoolDirectory }),
      node,
      repositoryRoot,
      worker,
      env: {
        XDG_RUNTIME_DIR: runtimeDirectory,
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${busPath}`,
        LC_ALL: "C",
      },
    };
  } catch (error) {
    if (error instanceof Exit) return { exit: error.code };
    throw error;
  }
}

function statOf(path, follow) {
  try {
    return follow ? statSync(path) : lstatSync(path);
  } catch {
    return undefined;
  }
}

export const realHost = {
  uid: () => process.getuid(),
  home: () => process.env.HOME ?? "",
  runtimeDirectory: () => process.env.XDG_RUNTIME_DIR ?? "",
  isDirectory: (path) => statOf(path, true)?.isDirectory() ?? false,
  isSymbolicLink: (path) => statOf(path, false)?.isSymbolicLink() ?? false,
  isSocket: (path) => statOf(path, true)?.isSocket() ?? false,
  isFile: (path) => statOf(path, true)?.isFile() ?? false,
  ownedByMe: (path) => statOf(path, true)?.uid === process.geteuid(),
  executable(path) {
    try {
      accessSync(path, fs.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  parentExecutable() {
    try {
      return readlinkSync(`/proc/${process.ppid}/exe`);
    } catch {
      return undefined;
    }
  },
  launcherDirectory() {
    try {
      return realpathSync(dirname(fileURLToPath(import.meta.url)));
    } catch {
      return undefined;
    }
  },
  realPath(path) {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  },
};

function readStandardInput() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks)));
    process.stdin.on("error", reject);
  });
}

async function main() {
  const plan = artifactProbePlan(process.argv.slice(2), realHost);
  if ("exit" in plan) process.exit(plan.exit);
  let frame;
  try {
    frame = await readStandardInput();
  } catch {
    process.exit(SOFTWARE);
  }
  const permission = workerPermission(
    frame.toString("utf8"),
    plan.repositoryRoot,
  );
  if (permission === undefined) process.exit(REFUSED);
  const child = spawn(plan.command, [
    ...plan.unitArguments,
    ...workerArguments({ ...plan, permission }),
  ], { env: plan.env, stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.on("error", () => {});
  child.stdin.end(frame);
  child.on("error", () => process.exit(127));
  child.on("exit", (code, signal) => {
    process.exit(signal ? 128 + (constants.signals[signal] ?? 0) : code ?? 1);
  });
}

if (import.meta.main) await main();
