import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const ANDROID_EMULATOR_CAPABILITY = "android-emulator";
export const ANDROID_EMULATOR_TOOLCHAIN = "android-emulator";
export const KVM_DEVICE = "/dev/kvm";
export const ANDROID_CONSOLE_PORT = 5554;
const PROCESS_GROUP_LAUNCHER = "/usr/bin/setsid";

export type AndroidSetupReason =
  | "kvm_missing"
  | "emulator_missing"
  | "adb_missing"
  | "avd_missing";

export type AndroidEmulatorSetup = Readonly<{
  state: "ready" | AndroidSetupReason;
  sdkRoot: string | null;
  emulator: string | null;
  adb: string | null;
  avd: string | null;
  avdHome: string;
}>;

type Environment = Readonly<Record<string, string | undefined>>;

function absolute(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text && text.startsWith("/") && !text.includes(",") ? text : undefined;
}

export function androidSdkRoot(env: Environment): string | undefined {
  return absolute(env.BAKERY_WORKER_ANDROID_SDK);
}

export function androidAvdHome(env: Environment): string {
  return join(absolute(env.HOME) ?? "/nonexistent", ".android", "avd");
}

export function androidToolCandidates(
  env: Environment,
  tool: "emulator" | "adb",
): string[] {
  const root = androidSdkRoot(env);
  const folder = tool === "emulator" ? "emulator" : "platform-tools";
  const onPath = (env.PATH ?? "").split(":")
    .filter((directory) =>
      directory.startsWith("/") && !directory.includes(",")
    )
    .map((directory) => join(directory, tool));
  return [...(root ? [join(root, folder, tool)] : []), ...onPath];
}

function runnable(path: string): boolean {
  try {
    const info = statSync(path);
    return info.isFile() && (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function kvmUsable(device: string): boolean {
  try {
    accessSync(device, constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function virtualDevices(avdHome: string): string[] {
  try {
    return readdirSync(avdHome)
      .filter((name) => name.endsWith(".ini"))
      .map((name) => name.slice(0, -".ini".length))
      .sort();
  } catch {
    return [];
  }
}

export function probeAndroidEmulator(
  env: Environment,
  kvmDevice: string = KVM_DEVICE,
): AndroidEmulatorSetup {
  const avdHome = androidAvdHome(env);
  const emulator = androidToolCandidates(env, "emulator").find(runnable) ??
    null;
  const adb = androidToolCandidates(env, "adb").find(runnable) ?? null;
  const devices = virtualDevices(avdHome);
  const wanted = env.BAKERY_WORKER_ANDROID_AVD?.trim();
  const avd = wanted
    ? (devices.includes(wanted) ? wanted : null)
    : devices[0] ??
      null;
  const facts = {
    sdkRoot: androidSdkRoot(env) ?? null,
    emulator,
    adb,
    avd,
    avdHome,
  };
  if (!kvmUsable(kvmDevice)) return { state: "kvm_missing", ...facts };
  if (emulator === null) return { state: "emulator_missing", ...facts };
  if (adb === null) return { state: "adb_missing", ...facts };
  if (avd === null) return { state: "avd_missing", ...facts };
  return { state: "ready", ...facts };
}

export function androidLaunchGrants(
  env: Environment,
): Readonly<{ read: string[]; run: string[]; net: string[] }> {
  const candidates = [
    ...androidToolCandidates(env, "emulator"),
    ...androidToolCandidates(env, "adb"),
  ];
  const setup = probeAndroidEmulator(env);
  const tools = [setup.emulator, setup.adb].filter((path) => path !== null);
  return {
    read: [...candidates, setup.avdHome, KVM_DEVICE],
    run: tools.length > 0 ? [...tools, PROCESS_GROUP_LAUNCHER] : tools,
    net: setup.state === "ready" ? ["127.0.0.1:0"] : [],
  };
}
