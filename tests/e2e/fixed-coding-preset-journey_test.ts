import { type ChildExit, spawnChild } from "../../scripts/ci/run-command.ts";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { nodeTestArgs } from "../helpers/node-child.ts";

const CHILD_TIMEOUT_MS = 1_800_000;
const CHILD_KILL_GRACE_MS = 5_000;
type ChildTimer = number | NodeJS.Timeout;

async function runBounded(
  command: string,
  args: readonly string[],
): Promise<ChildExit> {
  const child = spawnChild(command, args, {
    stdout: "inherit",
    stderr: "inherit",
  });
  let killTimer: ChildTimer | undefined;
  const timeoutTimer = setTimeout(() => {
    child.kill("SIGTERM");
    killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, CHILD_KILL_GRACE_MS);
  }, CHILD_TIMEOUT_MS);
  try {
    return await child.status;
  } finally {
    clearTimeout(timeoutTimer);
    clearTimeout(killTimer);
  }
}

test(
  "fixed coding preset journey runs from the web app through real Inngest and the production worker",
  async () => {
    const dockerHost = process.env.DOCKER_HOST?.trim();
    if (!dockerHost) throw new Error("DOCKER_HOST_REQUIRED");
    const childPath = new URL(
      "./fixed-coding-preset-journey.child.ts",
      import.meta.url,
    ).pathname;
    const ownerUnit = `bakery-preset-journey-${crypto.randomUUID()}.scope`;
    const status = await runBounded("systemd-run", [
      "--user",
      "--scope",
      "--quiet",
      "--property=Delegate=yes",
      `--unit=${ownerUnit}`,
      `--setenv=DOCKER_HOST=${dockerHost}`,
      `--setenv=BAKERY_E2E_OWNER_UNIT=${ownerUnit}`,
      process.execPath,
      ...nodeTestArgs(childPath),
    ]);
    assertEquals(
      status.success,
      true,
      `DELEGATED_FULL_STACK_FAILED:${status.code}`,
    );
  },
);
