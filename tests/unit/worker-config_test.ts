import { assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  readWorkerConfig,
  readWorkerEnvironment,
  readWorkerLaunchPermissions,
  WORKER_RUNTIME_ENVIRONMENT_NAMES,
} from "../../apps/worker/src/config.ts";
import process from "node:process";
import { test } from "node:test";

const HARNESS_PREFIXES = ["CODEX", "PI", "CLAUDE"] as const;

/**
 * Runs `body` with the given process environment values set and restores every
 * touched name afterwards, so the real `readWorkerEnvironment()` allow-list
 * read is what feeds the config under test.
 */
function withProcessEnvironment(
  values: Record<string, string>,
  body: () => void,
): void {
  const previous = new Map<string, string | undefined>();
  for (const name of Object.keys(values)) {
    previous.set(name, process.env[name]);
  }
  try {
    for (const [name, value] of Object.entries(values)) {
      process.env[name] = value;
    }
    body();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const workerBase = {
  BAKERY_SERVER_URL: "http://127.0.0.1:8000",
  BAKERY_WORKER_STATE_DIR: "/tmp/bakery-worker-config-test-state",
  BAKERY_WORKER_CAPABILITIES: "git",
};

for (const prefix of HARNESS_PREFIXES) {
  test(`the ${prefix} harness model and effort names are in the worker env allow-list`, () => {
    const names: readonly string[] = WORKER_RUNTIME_ENVIRONMENT_NAMES;
    for (const suffix of ["MODEL", "EFFORT"]) {
      const name = `BAKERY_${prefix}_HARNESS_${suffix}`;
      assertEquals(
        names.includes(name),
        true,
        `WORKER_RUNTIME_ENVIRONMENT_NAMES omits ${name}`,
      );
    }
  });

  test(`readWorkerEnvironment delivers the ${prefix} harness model and effort pins to the harness settings`, () => {
    withProcessEnvironment({
      ...workerBase,
      [`BAKERY_${prefix}_HARNESS`]: "1",
      [`BAKERY_${prefix}_HARNESS_REPOSITORY`]: "/tmp/bakery-harness-repo",
      [`BAKERY_${prefix}_HARNESS_MODEL`]: "claude-sonnet-5-5",
      [`BAKERY_${prefix}_HARNESS_EFFORT`]: "high",
    }, () => {
      const environment = readWorkerEnvironment();
      assertEquals(
        environment[`BAKERY_${prefix}_HARNESS_MODEL`],
        "claude-sonnet-5-5",
      );
      assertEquals(environment[`BAKERY_${prefix}_HARNESS_EFFORT`], "high");
      const config = readWorkerConfig();
      assertEquals(config.codingHarness?.model, "claude-sonnet-5-5");
      assertEquals(config.codingHarness?.effort, "high");
    });
  });
}

test("the worker may write the Claude login folder so a renewal can be saved", () => {
  const claude = {
    ...workerBase,
    HOME: "/home/bakery",
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/bakery-harness-repo",
  };
  const writable = (env: Record<string, string>) =>
    readWorkerLaunchPermissions(env, "/srv/bakery").write;
  assertEquals(writable(claude).includes("/home/bakery/.claude"), true);
  assertEquals(
    writable({ ...claude, BAKERY_CLAUDE_AUTH_SOURCE_DIR: "/srv/claude" })
      .includes("/srv/claude"),
    true,
  );
  assertEquals(
    writable({ ...workerBase, HOME: "/home/bakery" })
      .includes("/home/bakery/.claude"),
    false,
  );
});

test("an invalid claude model pin set in the process environment faults instead of being dropped", () => {
  withProcessEnvironment({
    ...workerBase,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/bakery-harness-repo",
    BAKERY_CLAUDE_HARNESS_MODEL: "bad model with spaces",
  }, () => {
    assertThrows(
      () => readWorkerConfig(),
      Error,
      "BAKERY_CLAUDE_HARNESS_MODEL_INVALID",
    );
  });
});
