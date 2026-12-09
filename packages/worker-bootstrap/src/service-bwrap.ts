import { BUILD_TRUST_FILE } from "./build-trust.ts";
import { WORKER_START_FILE } from "./worker-start.ts";

export const SYSTEM_BWRAP = "/usr/bin/bwrap";
export const WORKER_BWRAP_DIRECTORY = "/usr/lib/bakery-worker";
export const WORKER_SETUP_DIRECTORY = "/etc/bakery-worker";
export const ROOT_SETUP_FILE = "root-setup.json";
export const ROOT_SETUP_PATH = `/var/lib/bakery-worker/${ROOT_SETUP_FILE}`;
export const LINKED_BUILD_TRUST_PATH =
  `${WORKER_SETUP_DIRECTORY}/${BUILD_TRUST_FILE}`;
export const LINKED_WORKER_START =
  `${WORKER_BWRAP_DIRECTORY}/${WORKER_START_FILE}`;
export const ROOT_SETUP_LEVEL = 1;
export const WORKER_BWRAP = `${WORKER_BWRAP_DIRECTORY}/bwrap`;
export const WORKER_BWRAP_REMOVE = `${WORKER_BWRAP_DIRECTORY}/remove-bwrap.sh`;
export const WORKER_BWRAP_PROFILE_STAGING =
  "/etc/apparmor.d/.bakery-worker-bwrap.new";
export const WORKER_BWRAP_PROFILE = "/etc/apparmor.d/bakery-worker-bwrap";
export const WORKER_BWRAP_SERVICE =
  "/etc/systemd/system/bakery-worker-bwrap.service";
export const WORKER_BWRAP_WATCH =
  "/etc/systemd/system/bakery-worker-bwrap.path";
export const USERNS_RESTRICTION =
  "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";

export function workerBwrapProfile(): string {
  return [
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    `profile bakery-worker-bwrap ${WORKER_BWRAP} flags=(unconfined) {`,
    "  userns,",
    "  include if exists <local/bakery-worker-bwrap>",
    "}",
    "",
  ].join("\n");
}

export function workerBwrapService(account: string): string {
  return [
    "[Unit]",
    "Description=Bakery worker copy of Bubblewrap",
    "Before=bakery-worker.service",
    "",
    "[Service]",
    "Type=oneshot",
    `ExecStart=/usr/bin/install -D -m 0750 -o root -g ${account} ${SYSTEM_BWRAP} ${WORKER_BWRAP}.new`,
    `ExecStart=/usr/bin/mv -f ${WORKER_BWRAP}.new ${WORKER_BWRAP}`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

export function workerBwrapWatch(): string {
  return [
    "[Unit]",
    "Description=Refresh the Bakery worker copy of Bubblewrap after an update",
    "",
    "[Path]",
    `PathChanged=${SYSTEM_BWRAP}`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

export function workerBwrapRemoveScript(): string {
  return [
    "#!/bin/sh",
    "set -eu",
    "systemctl disable --now bakery-worker-bwrap.path bakery-worker-bwrap.service || true",
    `rm -f ${WORKER_BWRAP_WATCH} ${WORKER_BWRAP_SERVICE}`,
    "systemctl daemon-reload || true",
    `rm -f ${WORKER_BWRAP_PROFILE_STAGING}`,
    `if [ -f ${WORKER_BWRAP_PROFILE} ]; then`,
    `  apparmor_parser -R ${WORKER_BWRAP_PROFILE} || true`,
    `  rm -f ${WORKER_BWRAP_PROFILE}`,
    "fi",
    `rm -f ${WORKER_BWRAP} ${WORKER_BWRAP}.new ${WORKER_BWRAP_REMOVE} ${LINKED_WORKER_START} ${ROOT_SETUP_PATH} ${LINKED_BUILD_TRUST_PATH}`,
    `rmdir ${WORKER_BWRAP_DIRECTORY} ${WORKER_SETUP_DIRECTORY} 2>/dev/null || true`,
    "",
  ].join("\n");
}
