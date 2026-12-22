import process from "node:process";
import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import {
  readWorkerConfig,
  readWorkerEnvironment,
  readWorkerVersion,
  WORKER_RUNTIME_ENVIRONMENT_NAMES,
} from "../../apps/worker/src/config.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CHECKOUT_BUILD = "0.0.0-build.0123456789ab";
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

test("a worker started from a checkout reports the build of its commit", () => {
  assertEquals(
    readWorkerVersion({ BAKERY_WORKER_CHECKOUT_COMMIT: COMMIT }),
    CHECKOUT_BUILD,
  );
});

test("the development placeholder the worker scripts pass does not hide the checkout build", () => {
  assertEquals(
    readWorkerVersion({
      BAKERY_VERSION: "0.0.0-dev",
      BAKERY_WORKER_CHECKOUT_COMMIT: COMMIT.toUpperCase(),
    }),
    CHECKOUT_BUILD,
  );
});

test("a worker started from a release reports that release", () => {
  assertEquals(
    readWorkerVersion({
      BAKERY_VERSION: "0.0.0-build.fedcba987654",
      BAKERY_WORKER_CHECKOUT_COMMIT: COMMIT,
    }),
    "0.0.0-build.fedcba987654",
  );
});

test("a worker with no release and no checkout commit stays on the development version", () => {
  assertEquals(readWorkerVersion({}), "0.0.0-dev");
  assertEquals(
    readWorkerVersion({ BAKERY_VERSION: "0.0.0-dev" }),
    "0.0.0-dev",
  );
});

test("a checkout commit that is not a full commit id is refused", () => {
  assertThrows(
    () => readWorkerVersion({ BAKERY_WORKER_CHECKOUT_COMMIT: "0123456" }),
    Error,
    "BAKERY_WORKER_CHECKOUT_COMMIT_INVALID",
  );
});

test("the checkout commit reaches the worker config through the worker environment", () => {
  const names: readonly string[] = WORKER_RUNTIME_ENVIRONMENT_NAMES;
  assert(names.includes("BAKERY_WORKER_CHECKOUT_COMMIT"));
  withProcessEnvironment({
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_STATE_DIR: "/tmp/bakery-worker-checkout-build-state",
    BAKERY_WORKER_CAPABILITIES: "git",
    BAKERY_VERSION: "0.0.0-dev",
    BAKERY_WORKER_CHECKOUT_COMMIT: COMMIT,
  }, () => {
    const environment = readWorkerEnvironment();
    assertEquals(environment.BAKERY_WORKER_CHECKOUT_COMMIT, COMMIT);
    assertEquals(readWorkerConfig().version, CHECKOUT_BUILD);
  });
});
