import { stat } from "node:fs/promises";
import { Command, isNotFound } from "@bakery/config/process";

/**
 * Starting a child in its own process group and signalling that group.
 *
 * Lives apart from harness-common.ts so that the git runner can use it without
 * importing the harness module (a cycle). harness-common re-exports the harness
 * names, so no importer changes.
 */

/** Absolute helper used to signal a process group under restricted run grants. */
export const HARNESS_GROUP_KILL_EXECUTABLE = "/usr/bin/kill";

export type HarnessGroupTeardown = {
  readonly status: "confirmed" | "unconfirmed";
  readonly via: "deno-kill" | "kill-helper" | "none";
  readonly reason?: string;
};

/** The part of a child process the group kill acts on. */
export type GroupedChild = {
  readonly pid: number;
  kill(signal: "SIGKILL"): void;
};

/** Signals a child sends to its group; the two a stop needs. */
export type GroupSignal = "SIGTERM" | "SIGKILL";

/**
 * Sends `signal` to the process group `pid` leads and awaits the result.
 * A direct kill can be refused; then the awaited kill helper signals the
 * group. Failure to signal the group is reported, never
 * silently downgraded. An empty group (ESRCH) means every member already
 * exited, which is confirmed.
 */
export async function signalProcessGroup(
  pid: number,
  signal: GroupSignal,
  killExecutable: string = HARNESS_GROUP_KILL_EXECUTABLE,
  kill: (pid: number, signal: GroupSignal) => void = directKill,
): Promise<HarnessGroupTeardown> {
  try {
    kill(-pid, signal);
    return { status: "confirmed", via: "deno-kill" };
  } catch (error) {
    return isGroupGone(error)
      ? { status: "confirmed", via: "deno-kill" }
      : await killGroupWithHelper(pid, killExecutable, signal);
  }
}

function directKill(pid: number, signal: GroupSignal): void {
  process.kill(pid, signal);
}

function isGroupGone(error: unknown): boolean {
  return isNotFound(error) ||
    (error instanceof Error && error.name === "NotFound") ||
    (typeof error === "object" && error !== null && "code" in error &&
      (error as { code: unknown }).code === "ESRCH");
}

/**
 * SIGKILL the child process group and await the result. See
 * {@link signalProcessGroup} for the grants and the failure reporting.
 */
export async function killHarnessProcessGroup(
  child: GroupedChild,
  killExecutable: string = HARNESS_GROUP_KILL_EXECUTABLE,
  kill: (pid: number, signal: GroupSignal) => void = directKill,
): Promise<HarnessGroupTeardown> {
  const teardown = await signalProcessGroup(
    child.pid,
    "SIGKILL",
    killExecutable,
    kill,
  );
  try {
    child.kill("SIGKILL");
  } catch {
    // The child already exited.
  }
  return teardown;
}

async function killGroupWithHelper(
  pid: number,
  killExecutable: string,
  signal: GroupSignal = "SIGKILL",
): Promise<HarnessGroupTeardown> {
  try {
    const result = await new Command(killExecutable, {
      args: ["-s", signal === "SIGTERM" ? "TERM" : "KILL", "--", `-${pid}`],
      clearEnv: true,
      stdin: "null",
      stdout: "null",
      stderr: "piped",
    }).output();
    if (result.success) return { status: "confirmed", via: "kill-helper" };
    // kill(1) exits 1 for both ESRCH and EPERM; only the former proves the
    // group is already empty.
    if (
      new TextDecoder().decode(result.stderr).includes("No such process")
    ) return { status: "confirmed", via: "kill-helper" };
    return {
      status: "unconfirmed",
      via: "none",
      reason: `group-kill-helper-exit-${result.code}`,
    };
  } catch {
    return {
      status: "unconfirmed",
      via: "none",
      reason: "group-kill-helper-unavailable",
    };
  }
}

/**
 * The command that starts `executable` as the leader of its own process group,
 * through `/usr/bin/setsid` (which execs it, so the pid is unchanged). Without
 * setsid the child is started directly and `grouped` is false: signalling its
 * group would then reach the worker's own.
 */
export async function spawnInOwnProcessGroup(
  executable: string,
  args: readonly string[],
): Promise<{ command: string; args: string[]; grouped: boolean }> {
  try {
    await stat("/usr/bin/setsid");
    return {
      command: "/usr/bin/setsid",
      args: [executable, ...args],
      grouped: true,
    };
  } catch {
    return { command: executable, args: [...args], grouped: false };
  }
}
