import type {
  PreviewStartResponse,
  SimulatorOverviewResponse,
} from "../../api/client.ts";

export type SimulatorSetupReason = NonNullable<
  SimulatorOverviewResponse["setupReason"]
>;

export type SimulatorUnavailable =
  | "no_repository"
  | "no_run"
  | "archived";

export type SimulatorPanel =
  | { readonly kind: "loading" }
  | { readonly kind: "loadFailed" }
  | {
    readonly kind: "idle";
    readonly machine: string | null;
  }
  | {
    readonly kind: "stopped";
    readonly machine: string | null;
  }
  | {
    readonly kind: "starting";
    readonly start: PreviewStartResponse;
  }
  | {
    readonly kind: "ready";
    readonly start: PreviewStartResponse;
  }
  | {
    readonly kind: "failed";
    readonly start: PreviewStartResponse;
  }
  | {
    readonly kind: "needsSetup";
    readonly machine: string | null;
    readonly reason: SimulatorSetupReason;
  }
  | {
    readonly kind: "otherTask";
    readonly machine: string | null;
    readonly busyTaskId: string | null;
  }
  | { readonly kind: "offline"; readonly machine: string | null }
  | { readonly kind: "unavailable"; readonly reason: SimulatorUnavailable };

export function simulatorPanelOf(reads: {
  overview: SimulatorOverviewResponse | undefined;
  loadFailed: boolean;
}): SimulatorPanel {
  const { overview } = reads;
  if (overview === undefined) {
    return reads.loadFailed ? { kind: "loadFailed" } : { kind: "loading" };
  }
  const { start } = overview;
  if (start?.status === "starting") return { kind: "starting", start };
  if (start?.status === "ready") return { kind: "ready", start };
  const machine = overview.machineName;
  switch (overview.availability) {
    case "needs_setup":
      return {
        kind: "needsSetup",
        machine,
        reason: overview.setupReason ?? "unreported",
      };
    case "other_task":
      return { kind: "otherTask", machine, busyTaskId: overview.busyTaskId };
    case "offline":
      return { kind: "offline", machine };
    case "no_repository":
    case "no_run":
    case "archived":
      return { kind: "unavailable", reason: overview.availability };
    case "ready":
      break;
  }
  if (start?.status === "failed") return { kind: "failed", start };
  if (start?.status === "stopped") return { kind: "stopped", machine };
  return { kind: "idle", machine };
}

export function simulatorPollsWhileStarting(
  overview: SimulatorOverviewResponse | undefined,
): boolean {
  return overview?.start?.status === "starting";
}

export type SimulatorStepName = "boot" | "install" | "open";
export type SimulatorStepMark = "done" | "running" | "pending" | "skipped";

export function simulatorStepMarks(
  step: PreviewStartResponse["step"],
): Readonly<Record<SimulatorStepName, SimulatorStepMark>> {
  switch (step) {
    case "install":
    case "open":
      return { boot: "done", install: "skipped", open: "skipped" };
    case "boot":
    case null:
      return { boot: "running", install: "pending", open: "pending" };
  }
}

export type SimulatorFailureReason =
  | "kvm_missing"
  | "emulator_missing"
  | "adb_missing"
  | "avd_missing"
  | "boot_timeout"
  | "emulator_exited"
  | "machine_offline"
  | "other";

export function simulatorFailureReasonOf(
  code: PreviewStartResponse["failureCode"],
): SimulatorFailureReason {
  switch (code) {
    case "kvm_missing":
    case "emulator_missing":
    case "adb_missing":
    case "avd_missing":
    case "boot_timeout":
    case "emulator_exited":
    case "machine_offline":
      return code;
    default:
      return "other";
  }
}

export type SimulatorRunFailure =
  | "unavailable"
  | "archived"
  | "forbidden"
  | "offline"
  | "failed";

export function simulatorRunFailureOf(
  status: number | null,
  reason: string | null,
  offline: boolean,
): SimulatorRunFailure {
  if (offline) return "offline";
  if (status === 403) return "forbidden";
  if (reason === "task_archived") return "archived";
  if (status === 409 && reason?.startsWith("simulator_")) return "unavailable";
  return "failed";
}

export function screenshotUrlOf(previewUrl: string, refresh: number): string {
  const url = new URL("/screen.png", previewUrl);
  url.searchParams.set("refresh", String(refresh));
  return url.toString();
}
