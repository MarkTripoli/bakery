#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  accessSync,
  constants as fs,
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUNTIME_SECONDS = /^(?:[1-9]|1[0-9]|2[0-9]|30)$/;
const PARENT_NODE = /^\/.*\/node$/s;
const SYSTEMD_RUN = "/usr/bin/systemd-run";
const SYSTEMCTL = "/usr/bin/systemctl";
const JOURNALCTL = "/usr/bin/journalctl";

export const DRAFT_UNIT_PROPERTIES = Object.freeze([
  "--property=MemoryMax=268435456",
  "--property=MemorySwapMax=0",
  "--property=TasksMax=32",
  "--property=CPUQuota=100%",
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

function unitFor(id) {
  if (!UUID.test(id)) exit(REFUSED);
  return `bakery-draft-${id}`;
}

function requireCount(operands, count) {
  if (operands.length !== count) exit(REFUSED);
}

function executable(path) {
  try {
    accessSync(path, fs.X_OK);
    return true;
  } catch {
    return false;
  }
}

function needSystemd(host) {
  if (!host.executable(SYSTEMD_RUN) || !host.executable(SYSTEMCTL)) {
    exit(UNAVAILABLE);
  }
}

export const DRAFT_BOUNDARY_ARGUMENTS = Object.freeze([
  "--ro-root",
  "--hostname",
  "bakery-draft-worker",
  "--",
]);

export function runArguments(
  { unit, runtimeSeconds, boundary, node, worker, knowledge, loroLink, loro },
) {
  return [
    "--user",
    "--pipe",
    "--wait",
    "--quiet",
    `--unit=${unit}`,
    ...DRAFT_UNIT_PROPERTIES.slice(0, 4),
    `--property=RuntimeMaxSec=${runtimeSeconds}s`,
    ...DRAFT_UNIT_PROPERTIES.slice(4),
    boundary,
    ...DRAFT_BOUNDARY_ARGUMENTS,
    node,
    "--permission",
    `--allow-fs-read=${worker}`,
    `--allow-fs-read=${knowledge}/drafts.ts`,
    `--allow-fs-read=${loroLink}`,
    `--allow-fs-read=${loro}`,
    worker,
  ];
}

function runPlan(operands, host) {
  requireCount(operands, 2);
  const unit = unitFor(operands[0]);
  if (!RUNTIME_SECONDS.test(operands[1])) exit(REFUSED);
  needSystemd(host);
  const node = host.parentExecutable();
  if (node === undefined || !PARENT_NODE.test(node)) exit(SOFTWARE);
  const root = host.repositoryRoot();
  if (root === undefined) exit(SOFTWARE);
  const boundary = `${root}/infra/exec-boundary/launch.sh`;
  if (!host.executable(boundary)) exit(SOFTWARE);
  const knowledge = `${root}/apps/server/src/modules/knowledge`;
  const worker = `${knowledge}/draft-import-worker.ts`;
  if (!host.isFile(worker)) exit(SOFTWARE);
  const loroLink = `${root}/apps/server/node_modules/loro-crdt`;
  const loro = host.realDirectory(loroLink);
  if (loro === undefined) exit(SOFTWARE);
  return [
    SYSTEMD_RUN,
    runArguments({
      unit,
      runtimeSeconds: operands[1],
      boundary,
      node,
      worker,
      knowledge,
      loroLink,
      loro,
    }),
  ];
}

function unitPlan(operands, build) {
  requireCount(operands, 1);
  return build(`${unitFor(operands[0])}.service`);
}

function operationPlan(name, operands, host) {
  switch (name) {
    case "run":
      return runPlan(operands, host);
    case "kill":
      return unitPlan(
        operands,
        (
          unit,
        ) => [SYSTEMCTL, [
          "--user",
          "kill",
          "--kill-who=all",
          "--signal=KILL",
          unit,
        ]],
      );
    case "stop":
      return unitPlan(
        operands,
        (unit) => [SYSTEMCTL, ["--user", "stop", unit]],
      );
    case "reset-failed":
      return unitPlan(
        operands,
        (unit) => [SYSTEMCTL, ["--user", "reset-failed", unit]],
      );
    case "show-boundary":
      return unitPlan(operands, (unit) => [SYSTEMCTL, [
        "--user",
        "show",
        unit,
        "--property=LoadState",
        "--property=ActiveState",
        "--property=ControlGroup",
        "--property=MainPID",
      ]]);
    case "show-private-users":
      return unitPlan(
        operands,
        (
          unit,
        ) => [SYSTEMCTL, [
          "--user",
          "show",
          unit,
          "--property=PrivateUsers",
          "--value",
        ]],
      );
    case "status":
      return unitPlan(operands, (unit) => [SYSTEMCTL, [
        "--user",
        "status",
        unit,
        "--no-pager",
        "--lines=8",
        "--output=short",
        "--full",
      ]]);
    case "journal":
      return unitPlan(operands, (unit) => [JOURNALCTL, [
        "--user",
        "--unit",
        unit,
        "--no-pager",
        "--lines",
        "20",
        "--output=cat",
      ]]);
    case "manager-version":
      requireCount(operands, 0);
      return [SYSTEMCTL, ["--user", "show", "--property=Version", "--value"]];
    default:
      return exit(REFUSED);
  }
}

export function draftSystemdPlan(argv, host) {
  try {
    if (argv.length < 1) exit(REFUSED);
    const uid = host.uid();
    if (!/^[0-9]+$/.test(String(uid ?? ""))) exit(SOFTWARE);
    const runtimeDirectory = `/run/user/${uid}`;
    const [name, ...operands] = argv;
    const [command, args] = operationPlan(name, operands, host);
    needSystemd(host);
    return {
      command,
      args,
      env: {
        XDG_RUNTIME_DIR: runtimeDirectory,
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtimeDirectory}/bus`,
        LC_ALL: "C",
      },
    };
  } catch (error) {
    if (error instanceof Exit) return { exit: error.code };
    throw error;
  }
}

export const realHost = {
  uid: () => process.getuid(),
  executable,
  parentExecutable() {
    try {
      return readlinkSync(`/proc/${process.ppid}/exe`);
    } catch {
      return undefined;
    }
  },
  repositoryRoot() {
    try {
      return realpathSync(
        join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
      );
    } catch {
      return undefined;
    }
  },
  isFile(path) {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  realDirectory(path) {
    try {
      const real = realpathSync(path);
      return statSync(real).isDirectory() ? real : undefined;
    } catch {
      return undefined;
    }
  },
};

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
  const plan = draftSystemdPlan(process.argv.slice(2), realHost);
  if ("exit" in plan) process.exit(plan.exit);
  execChild(plan);
}
