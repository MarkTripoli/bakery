/**
 * #50 AC1/AC2: one complete headless factory scenario on one real stack. The
 * scenario itself is the child (it needs a delegated cgroup for the production
 * worker, so it runs inside its own systemd scope, as the fixed coding preset
 * journey does). This parent relays the child's output and fails unless the
 * child printed every required case, in order (tests/helpers/full-acceptance/cases.ts).
 */
import { spawnChild } from "../../scripts/ci/run-command.ts";
import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  assertFullAcceptanceCases,
  parseFullAcceptanceCases,
} from "../helpers/full-acceptance/cases.ts";
import { nodeTestArgs } from "../helpers/node-child.ts";
import { relay } from "./helpers/relay.ts";

const CHILD_TIMEOUT_MS = 2_400_000;
const CHILD_KILL_GRACE_MS = 5_000;
const SCRIPTED_COORDINATOR_DIR =
  "/workspace/tests/fixtures/scripted-coordinator";
const SECRETS_KEY_FILE = "/workspace/tests/fixtures/secret-identity-key.bin";
const SECRETS_KEY_ID = "ticket-e2e-key-v1";

test(
  "a fresh checkout delivers through REST, MCP, a worker, a question, a signed GitHub event and forced restarts, exactly once (#50)",
  async () => {
    const dockerHost = process.env.DOCKER_HOST?.trim();
    const childPath = new URL(
      "./prove-full-headless-factory-delivery-and-recovery-from-a-fresh-checkout.child.ts",
      import.meta.url,
    ).pathname;
    const ownerUnit = `bakery-full-acceptance-${crypto.randomUUID()}.scope`;
    const child = spawnChild("systemd-run", [
      "--user",
      "--scope",
      "--quiet",
      "--property=Delegate=yes",
      `--unit=${ownerUnit}`,
      ...(dockerHost ? [`--setenv=DOCKER_HOST=${dockerHost}`] : []),
      `--setenv=BAKERY_E2E_OWNER_UNIT=${ownerUnit}`,
      // Read by the compose stack at boot, so every later restart keeps them.
      // The scripted coordinator is a test-only executor.
      "--setenv=BAKERY_ENV=test",
      `--setenv=BAKERY_SCRIPTED_COORDINATOR_DIR=${SCRIPTED_COORDINATOR_DIR}`,
      `--setenv=BAKERY_SECRETS_KEY_FILE=${SECRETS_KEY_FILE}`,
      `--setenv=BAKERY_SECRETS_KEY_ID=${SECRETS_KEY_ID}`,
      process.execPath,
      ...nodeTestArgs(childPath),
    ], { stderr: "inherit" });
    const stdout = child.stdout;
    if (!stdout) throw new Error("FULL_ACCEPTANCE_CHILD_STDOUT_MISSING");
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTimer = setTimeout(() => {
      child.kill("SIGTERM");
      killTimer = setTimeout(
        () => child.kill("SIGKILL"),
        CHILD_KILL_GRACE_MS,
      );
    }, CHILD_TIMEOUT_MS);
    try {
      const [status, output] = await Promise.all([
        child.status,
        relay(stdout),
      ]);
      assertEquals(
        status.success,
        true,
        `FULL_ACCEPTANCE_CHILD_FAILED:${status.code}`,
      );
      assertFullAcceptanceCases(parseFullAcceptanceCases(output));
    } finally {
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
    }
  },
);
