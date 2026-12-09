import { dirname, join } from "node:path";
import { LinkStepFailed } from "./link.ts";
import type { PairingBinding } from "./pairing.ts";
import { NATIVE_RUNTIME_REQUIRED_EXECUTABLES } from "../../contracts/src/native-runtime-tools.ts";
import {
  BWRAP_MISSING_EXIT,
  linuxLinkScript,
  macLinkService,
  MINIMUM_SYSTEMD,
  MISSING_TOOL_EXIT_BASE,
  APPARMOR_REFUSED_EXIT,
  BUILD_TRUST_MISSING_EXIT,
  NAMESPACES_REFUSED_EXIT,
  NODE_UNUSABLE_EXIT,
  REGISTRATION_SET_ASIDE,
  SYSTEMD_TOO_OLD_EXIT,
} from "./service-link.ts";

export type ServiceRunner = Readonly<{
  run: (argv: readonly string[], log: string) => Promise<number>;
  writeFile: (path: string, text: string, mode: number) => Promise<void>;
  remove: (path: string) => Promise<void>;
  move: (from: string, to: string) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
  makeDirectory: (path: string) => Promise<void>;
}>;

export type ServiceHost = Readonly<{
  target: "linux" | "macos";
  root: string;
  home: string;
  uid: number | null;
  username: string;
  node: string;
  serverBuild?: boolean;
}>;

export function serviceLog(root: string): string {
  return join(root, "service.log");
}

export const REPAIR_HOST_MISMATCH_EXIT = 3;

function toolRemedy(path: string): string {
  if (path === "/usr/bin/node") {
    return "Install Node.js 24 or newer system-wide so that /usr/bin/node exists; one installed for a single user, as nvm and mise do, is not enough.";
  }
  if (path === "/usr/bin/git") return "Install the git package.";
  return path === "/usr/bin/ip"
    ? "Install the iproute2 package."
    : "Install the package that provides it.";
}

function unmetRequirement(code: number, node: string): string | undefined {
  const unchanged = "The service was left as it was.";
  const tool =
    NATIVE_RUNTIME_REQUIRED_EXECUTABLES[code - MISSING_TOOL_EXIT_BASE];
  if (tool !== undefined) {
    return `${tool} is missing or the bakery-worker account cannot run it, and every run needs it. ${unchanged} ${
      toolRemedy(tool)
    } Then run the command again.`;
  }
  switch (code) {
    case NODE_UNUSABLE_EXIT:
      return `The bakery-worker account cannot run Node.js at ${node}. ${unchanged} Install Node.js 24 or newer where every account can run it, then run the command with that Node.js.`;
    case SYSTEMD_TOO_OLD_EXIT:
      return `This machine does not run systemd ${MINIMUM_SYSTEMD} or newer, which the worker service needs. ${unchanged} Use a newer Linux release, such as Ubuntu 24.04 or Debian 13, then run the command again.`;
    case BWRAP_MISSING_EXIT:
      return `Bubblewrap is not installed at /usr/bin/bwrap. ${unchanged} Install the bubblewrap package, then run the command again.`;
    case NAMESPACES_REFUSED_EXIT:
      return `The bakery-worker account cannot create user namespaces, which the worker needs to isolate its work. ${unchanged} Check that kernel.unprivileged_userns_clone and user.max_user_namespaces do not switch them off, and that the AppArmor profile at /etc/apparmor.d/bakery-worker-bwrap is loaded (sudo apparmor_status), then run the command again.`;
    case APPARMOR_REFUSED_EXIT:
      return `This machine restricts user namespaces, and apparmor_parser could not load the profile for the worker's copy of Bubblewrap. ${unchanged} Install the apparmor package (it provides apparmor_parser) and check that AppArmor is running, then run the command again.`;
    case BUILD_TRUST_MISSING_EXIT:
      return `The worker came from this Bakery server, but the server's signing key was not saved with it, so the worker could not check its updates. ${unchanged} Run the command again.`;
    default:
      return undefined;
  }
}

export async function startLinkedService(
  binding: PairingBinding,
  host: ServiceHost,
  runner: ServiceRunner,
  repairOf: string | null = null,
): Promise<void> {
  const log = serviceLog(host.root);
  if (host.target === "linux") {
    const code = await runner.run(
      [
        "sudo",
        "sh",
        "-c",
        linuxLinkScript(
          binding,
          host.root,
          host.node,
          repairOf,
          host.serverBuild === true,
        ),
      ],
      log,
    );
    if (code === REPAIR_HOST_MISMATCH_EXIT && repairOf !== null) {
      throw new LinkStepFailed(
        "This repair command is for another machine. The service was not changed.",
        log,
      );
    }
    const unmet = unmetRequirement(code, host.node);
    if (unmet !== undefined) throw new LinkStepFailed(unmet, log);
    if (code !== 0) {
      throw new LinkStepFailed("The service could not be added.", log);
    }
    return;
  }
  if (host.uid === null) {
    throw new LinkStepFailed("The service could not be added.", log);
  }
  const service = macLinkService(
    binding,
    host.root,
    host.username,
    host.home,
    host.uid,
    host.node,
  );
  const registration = join(host.root, "state", "registration.json");
  const setAside = join(host.root, "state", REGISTRATION_SET_ASIDE);
  if (repairOf !== null && await runner.exists(registration)) {
    await runner.move(registration, setAside);
  }
  await runner.makeDirectory(dirname(service.plistPath));
  await runner.writeFile(service.plistPath, service.plist, 0o644);
  const [bootout, bootstrap] = service.commands;
  await runner.run(bootout!, log);
  if ((await runner.run(bootstrap!, log)) !== 0) {
    if (repairOf !== null && await runner.exists(setAside)) {
      await runner.move(setAside, registration);
    }
    throw new LinkStepFailed("The service could not be started.", log);
  }
}
