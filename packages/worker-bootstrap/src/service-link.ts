import { join } from "node:path";
import { NATIVE_RUNTIME_REQUIRED_EXECUTABLES } from "../../contracts/src/native-runtime-tools.ts";
import { PAIRING_FILE, type PairingBinding, TOKEN_FILE } from "./pairing.ts";
import { BUILD_TRUST_DIRECTORY, buildTrustPath } from "./build-trust.ts";
import { renderWorkerStart, workerStartPath } from "./worker-start.ts";
import {
  environmentFilePath,
  environmentFileText,
  LINUX_SERVICE,
  LINUX_UNIT_PATH,
  MACOS_LABEL,
  renderLaunchAgent,
  renderSystemdUnit,
  type ServiceSpec,
} from "./service.ts";

export const LINK_LINUX_ACCOUNT = "bakery-worker";
export const REGISTRATION_SET_ASIDE = "registration.before-repair.json";
export const LINK_LINUX_ROOT = "/var/lib/bakery-worker";
export const NODE_UNUSABLE_EXIT = 69;
export const SYSTEMD_TOO_OLD_EXIT = 81;
export const BWRAP_MISSING_EXIT = 82;
export const NAMESPACES_REFUSED_EXIT = 83;
export const MINIMUM_SYSTEMD = 254;
export const MISSING_TOOL_EXIT_BASE = 90;
const BWRAP = "/usr/bin/bwrap";
const BWRAP_TRIAL = [
  BWRAP,
  "--unshare-user",
  "--unshare-ipc",
  "--unshare-pid",
  "--die-with-parent",
  "--ro-bind / /",
  "--dev /dev",
  "--proc /proc",
  "--tmpfs /tmp",
  "--chdir /",
  "/usr/bin/true",
].join(" ");
const UNSHARE_TRIAL =
  "/usr/bin/unshare --user --map-root-user --net --pid --mount-proc --fork --kill-child /usr/bin/true";

export function bindingSettings(
  binding: PairingBinding,
  root: string,
): Record<string, string> {
  return {
    BAKERY_SERVER_URL: binding.serverOrigin,
    BAKERY_WORKER_STATE_DIR: join(root, "state"),
    BAKERY_WORKER_ENROLLMENT_TOKEN_FILE: join(root, TOKEN_FILE),
    BAKERY_WORKER_NAME: binding.name,
    BAKERY_WORKER_SLOTS: String(binding.slots),
    BAKERY_WORKER_CAPABILITIES: binding.capabilities.join(","),
  };
}

export function harnessWorkspace(root: string): string {
  return join(root, "workspace");
}

export function linkServiceSpec(
  binding: PairingBinding,
  root: string,
  account: string,
  node: string,
): ServiceSpec {
  return {
    root,
    account,
    entry: workerStartPath(root),
    settings: {
      BAKERY_NODE: node,
      ...bindingSettings(binding, root),
      BAKERY_WORKER_AGENT_WORKSPACE: harnessWorkspace(root),
    },
  };
}

function quoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function fileFrom(text: string, path: string, mode: string, owner: string) {
  const marker = "BAKERY_WORKER_FILE_END";
  if (text.split("\n").includes(marker)) {
    throw new Error("SERVICE_FILE_MARKER_IN_TEXT");
  }
  return [
    `install -m ${mode} -o ${owner} -g ${owner} /dev/stdin ${
      quoted(path)
    } <<'${marker}'`,
    text.endsWith("\n") ? text.slice(0, -1) : text,
    marker,
  ].join("\n");
}

export function linuxLinkScript(
  binding: PairingBinding,
  sourceRoot: string,
  node: string,
  repairOf: string | null = null,
): string {
  const root = LINK_LINUX_ROOT;
  const account = LINK_LINUX_ACCOUNT;
  const spec = linkServiceSpec(binding, root, account, node);
  const source = quoted(sourceRoot);
  const target = quoted(root);
  const registration = quoted(join(root, "state", "registration.json"));
  const setAside = quoted(join(root, "state", REGISTRATION_SET_ASIDE));
  const buildTrustSource = quoted(buildTrustPath(sourceRoot));
  const buildTrustTarget = quoted(buildTrustPath(root));
  const hostPattern = repairOf === null
    ? ""
    : quoted(`"workerHostId" *: *"${repairOf}"`);
  const repairCheck = repairOf === null ? [] : [
    `grep -Eqs ${hostPattern} ${registration} || grep -Eqs ${hostPattern} ${setAside} || exit 3`,
  ];
  const repairSetAside = repairOf === null ? [] : [
    `if [ -e ${registration} ]; then mv -f ${registration} ${setAside}; fi`,
    `trap 'if [ -e ${setAside.replaceAll("'", "'\\''")} ]; then mv -f ${
      setAside.replaceAll("'", "'\\''")
    } ${registration.replaceAll("'", "'\\''")}; fi' EXIT`,
  ];
  const repairDone = repairOf === null ? [] : ["trap - EXIT"];
  const toolChecks = NATIVE_RUNTIME_REQUIRED_EXECUTABLES.map((path, at) =>
    `runuser -u ${account} -- test -x ${path} || exit ${
      MISSING_TOOL_EXIT_BASE + at
    }`
  );
  const sandboxTrials = [BWRAP_TRIAL, UNSHARE_TRIAL].map((trial) =>
    `runuser -u ${account} -- setpriv --no-new-privs ${trial} >/dev/null || exit ${NAMESPACES_REFUSED_EXIT}`
  );
  return [
    "set -eu",
    ...repairCheck,
    "systemd=$(systemctl --version 2>/dev/null | sed -n '1s/^systemd \\([0-9][0-9]*\\).*/\\1/p')",
    `[ "\${systemd:-0}" -ge ${MINIMUM_SYSTEMD} ] || exit ${SYSTEMD_TOO_OLD_EXIT}`,
    `[ -x ${BWRAP} ] || exit ${BWRAP_MISSING_EXIT}`,
    `id -u ${account} >/dev/null 2>&1 || useradd --system --user-group --home-dir ${target} --shell /usr/sbin/nologin ${account}`,
    `runuser -u ${account} -- ${
      quoted(node)
    } --version >/dev/null 2>&1 || exit ${NODE_UNUSABLE_EXIT}`,
    ...toolChecks,
    ...sandboxTrials,
    `install --directory --owner ${account} --group ${account} --mode 0700 ${target} ${
      quoted(harnessWorkspace(root))
    } ${quoted(join(root, "state"))}`,
    `cp -a ${source}/releases ${source}/current ${
      quoted(join(sourceRoot, PAIRING_FILE))
    } ${quoted(join(sourceRoot, TOKEN_FILE))} ${target}/`,
    `install --directory --owner ${account} --group ${account} --mode 0755 ${
      quoted(join(root, BUILD_TRUST_DIRECTORY))
    }`,
    `if [ -f ${buildTrustSource} ]; then install -m 0600 -o ${account} -g ${account} ${buildTrustSource} ${buildTrustTarget}; fi`,
    `chown -R ${account}:${account} ${target}`,
    fileFrom(renderWorkerStart(node), workerStartPath(root), "0755", account),
    fileFrom(
      environmentFileText(spec),
      environmentFilePath(root),
      "0600",
      account,
    ),
    fileFrom(renderSystemdUnit(spec), LINUX_UNIT_PATH, "0644", "root"),
    ...repairSetAside,
    "systemctl daemon-reload",
    `systemctl enable ${LINUX_SERVICE}`,
    `systemctl restart ${LINUX_SERVICE}`,
    ...repairDone,
    "",
  ].join("\n");
}

export type MacLinkService = Readonly<{
  plistPath: string;
  plist: string;
  commands: readonly (readonly string[])[];
}>;

export function macLinkService(
  binding: PairingBinding,
  root: string,
  account: string,
  home: string,
  uid: number,
  node: string,
): MacLinkService {
  const plistPath = join(
    home,
    "Library",
    "LaunchAgents",
    `${MACOS_LABEL}.plist`,
  );
  return {
    plistPath,
    plist: renderLaunchAgent(linkServiceSpec(binding, root, account, node)),
    commands: [
      ["launchctl", "bootout", `gui/${uid}/${MACOS_LABEL}`],
      ["launchctl", "bootstrap", `gui/${uid}`, plistPath],
    ],
  };
}
