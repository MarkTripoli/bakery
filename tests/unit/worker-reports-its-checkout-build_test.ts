import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const CHECKOUT_COMMIT_FUNCTION = /^checkout_commit\(\) \{\n[\s\S]*?^\}\n/m;

const runWorkerScript = readFileSync(
  new URL("../../apps/worker/scripts/run-worker.sh", import.meta.url),
  "utf8",
);

function checkoutCommitFunction(): string {
  const match = CHECKOUT_COMMIT_FUNCTION.exec(runWorkerScript);
  assert(match !== null, "run-worker.sh has no checkout_commit function");
  return match[0];
}

function checkoutCommitOf(directory: string): string | null {
  const script = `${checkoutCommitFunction()}checkout_commit "$1"`;
  try {
    return execFileSync("bash", ["-c", script, "_", directory], {
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", [
    "-c",
    "user.name=worker-build",
    "-c",
    "user.email=worker-build@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    ...args,
  ], { cwd, encoding: "utf8" }).trim();
}

function withTemporaryFolder(body: (folder: string) => void): void {
  const folder = realpathSync(
    mkdtempSync(join(tmpdir(), "bakery-worker-checkout-")),
  );
  try {
    body(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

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

test("run-worker.sh reads the commit of the checkout it starts from", () => {
  withTemporaryFolder((checkout) => {
    git(checkout, "init", "-q");
    git(checkout, "commit", "-q", "--allow-empty", "-m", "worker");
    assertEquals(
      checkoutCommitOf(checkout),
      git(checkout, "rev-parse", "HEAD"),
    );
  });
});

test("run-worker.sh reads no commit for a release folder inside another checkout", () => {
  withTemporaryFolder((checkout) => {
    git(checkout, "init", "-q");
    git(checkout, "commit", "-q", "--allow-empty", "-m", "outer");
    const release = join(checkout, "release");
    mkdirSync(release);
    assertEquals(checkoutCommitOf(release), null);
  });
});

test("run-worker.sh reads no commit outside a checkout", () => {
  withTemporaryFolder((folder) => {
    assertEquals(checkoutCommitOf(folder), null);
  });
});
