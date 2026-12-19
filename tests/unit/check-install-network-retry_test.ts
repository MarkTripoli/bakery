import { test } from "node:test";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  installBackoffMs,
  isDependencyInstall,
  isNetworkFetchFailure,
} from "../../apps/worker/src/check-install-retry.ts";
import {
  committedScratch,
  completedResult,
  disposeRun,
  faultCode,
  runCheckExecutor,
} from "../helpers/deterministic-checks/runner-fixture.ts";

const FAST_RETRY = { attempts: 3, backoffMs: [1, 1] };
const TLS_EOF =
  "Failed to fetch https://registry.npmjs.org/a/-/a-1.0.0.tgz: error sending request: client error (Connect): tls handshake eof";
const LOCKFILE_ERROR =
  "ERR_PNPM_OUTDATED_LOCKFILE Cannot install with frozen-lockfile";

function flakyInstaller(
  countFile: string,
  failures: number,
  message: string,
): string {
  return [
    "#!/bin/sh",
    `tries=$(cat '${countFile}' 2>/dev/null || echo 0)`,
    "tries=$((tries + 1))",
    `echo "$tries" > '${countFile}'`,
    `if [ "$tries" -le ${failures} ]; then echo '${message}' >&2; exit 1; fi`,
    "echo installed",
    "",
  ].join("\n");
}

async function installRun(failures: number, message: string) {
  const markers = await makeTempDir({ prefix: "bakery-install-retry-" });
  const countFile = join(markers, "tries");
  const scratch = await committedScratch(
    { pnpm: flakyInstaller(countFile, failures, message) },
    markers,
  );
  const run = await runCheckExecutor({
    scratch,
    commands: [{
      id: "install",
      argv: ["./pnpm", "install", "--frozen-lockfile"],
    }],
    installRetry: FAST_RETRY,
  });
  const tries = Number((await readFile(countFile, "utf8")).trim());
  return { run, tries };
}

test("an install command is recognised with or without corepack", () => {
  assert(
    isDependencyInstall(["corepack", "pnpm", "install", "--frozen-lockfile"]),
  );
  assert(isDependencyInstall(["npm", "ci"]));
  assert(isDependencyInstall(["/usr/bin/pnpm", "i"]));
  assert(!isDependencyInstall(["corepack", "pnpm", "exec", "dprint", "check"]));
  assert(!isDependencyInstall(["corepack", "pnpm", "typecheck"]));
  assert(!isDependencyInstall(["sh", "-c", "pnpm install"]));
});

test("registry network errors are network failures and lockfile errors are not", () => {
  assert(isNetworkFetchFailure(TLS_EOF));
  assert(
    isNetworkFetchFailure(
      "Error: Client network socket disconnected before secure TLS connection was established",
    ),
  );
  assert(isNetworkFetchFailure("Error: ERR_PNPM_TARBALL_FETCH_TARBALL"));
  assert(!isNetworkFetchFailure(LOCKFILE_ERROR));
});

test("the backoff grows and stays at its last step", () => {
  const retry = { attempts: 4, backoffMs: [5, 20] };
  assertEquals([1, 2, 3].map((n) => installBackoffMs(retry, n)), [5, 20, 20]);
});

test("an install that fails on the network and then succeeds passes", async () => {
  const { run, tries } = await installRun(2, TLS_EOF);
  try {
    const [observation] = completedResult(run.outcome).observations;
    assertEquals(
      [observation.result, observation.reason],
      ["passed", "verified"],
    );
    assertEquals(tries, 3);
  } finally {
    await disposeRun(run);
  }
});

test("an install that keeps failing on the network ends as a retryable fault with no report", async () => {
  const { run, tries } = await installRun(99, TLS_EOF);
  try {
    assertEquals(faultCode(run.outcome), "CHECK_DEPENDENCY_FETCH_FAILED");
    assert(run.outcome.status === "failed" && run.outcome.fault.retryable);
    assertEquals(run.publications.length, 0);
    assertEquals(tries, FAST_RETRY.attempts);
  } finally {
    await disposeRun(run);
  }
});

test("an install that fails on the lockfile is a failed check, tried once", async () => {
  const { run, tries } = await installRun(99, LOCKFILE_ERROR);
  try {
    const [observation] = completedResult(run.outcome).observations;
    assertEquals(
      [observation.result, observation.reason, observation.exitCode],
      ["failed", "exit_nonzero", 1],
    );
    assertEquals(tries, 1);
  } finally {
    await disposeRun(run);
  }
});
