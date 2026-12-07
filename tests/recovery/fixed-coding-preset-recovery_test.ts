import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { spawn } from "node:child_process";
import process from "node:process";
import { childStatus, type ExitStatus } from "./child-process.ts";

const CHILD_TIMEOUT_MS = 600_000;
const CHILD_KILL_GRACE_MS = 5_000;
type ChildTimer = number | NodeJS.Timeout;
async function runBounded(
  command: string,
  args: string[],
): Promise<ExitStatus> {
  const child = spawn(command, args, { stdio: "inherit" });
  let killTimer: ChildTimer | undefined;
  const timeoutTimer = setTimeout(() => {
    try {
      child.kill("SIGTERM");
    } catch {
      // The delegated child already exited.
    }
    killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The delegated child exited during its cleanup grace.
      }
    }, CHILD_KILL_GRACE_MS);
  }, CHILD_TIMEOUT_MS);
  try {
    return await childStatus(child);
  } finally {
    clearTimeout(timeoutTimer);
    clearTimeout(killTimer);
  }
}

test(
  "a killed worker held implement step is not run again by the restarted worker",
  async () => {
    const dockerHost = process.env.DOCKER_HOST?.trim();
    if (!dockerHost) throw new Error("DOCKER_HOST_REQUIRED");
    const temporaryDirectory = process.env.TMPDIR?.trim() || "/tmp";
    const childPath = new URL(
      "./fixed-coding-preset-recovery.child.ts",
      import.meta.url,
    ).pathname;
    const ownerUnit = `bakery-preset-recovery-${crypto.randomUUID()}.scope`;
    const status = await runBounded(
      "systemd-run",
      [
        "--user",
        "--scope",
        "--quiet",
        "--property=Delegate=yes",
        `--unit=${ownerUnit}`,
        `--setenv=DOCKER_HOST=${dockerHost}`,
        `--setenv=BAKERY_E2E_OWNER_UNIT=${ownerUnit}`,
        "deno",
        "test",
        "--allow-read",
        "--allow-env",
        `--allow-write=${temporaryDirectory}`,
        "--allow-run",
        "--allow-net",
        childPath,
      ],
    );
    assertEquals(
      status.success,
      true,
      `DELEGATED_FULL_STACK_FAILED:${status.code}`,
    );
  },
);
