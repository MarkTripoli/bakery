import { test } from "node:test";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { assert, assertEquals } from "../helpers/assert.ts";
import { makeTempDir } from "../helpers/temp.ts";
import {
  CHECK_INSTALL_ENVIRONMENT,
  CHECK_INSTALL_NETWORK_CONCURRENCY,
  findNetworkFetchFailure,
  installBackoffMs,
  isDependencyInstall,
} from "../../apps/worker/src/check-install-retry.ts";
import type { CheckNetwork } from "../../apps/worker/src/check-network.ts";
import { GATEWAY_MAX_OPEN } from "../../apps/worker/src/egress-gateway.ts";
import type {
  NativeOutputChannel,
  NativeOutputSink,
} from "../../apps/worker/src/native-output.ts";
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
const BLOCKED_GIT_DEPENDENCY =
  "ERR_PNPM_META_FETCH_FAIL GET https://git.corp-mirror.dev/pkg: request failed, reason: getaddrinfo EAI_AGAIN git.corp-mirror.dev";
const POSTINSTALL_LOCALHOST =
  "postinstall: Error: connect ECONNREFUSED 127.0.0.1:5432";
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

const REGISTRY_HOSTS = ["registry.npmjs.org"];

const passthroughNetwork: CheckNetwork = {
  open: () =>
    Promise.resolve({
      launch: (argv) => ({ executable: argv[0]!, args: argv.slice(1) }),
      close: () => Promise.resolve(),
    }),
  sweep: () => Promise.resolve(),
};

function transcript(): NativeOutputSink & { text(): string } {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  return {
    write(_channel: NativeOutputChannel, chunk: Uint8Array) {
      chunks.push(decoder.decode(chunk));
      return Promise.resolve();
    },
    sourceLost() {
      return Promise.resolve();
    },
    text: () => chunks.join(""),
  };
}

async function installRun(
  failures: number,
  message: string,
  output?: NativeOutputSink,
) {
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
    checkHosts: REGISTRY_HOSTS,
    checkNetwork: passthroughNetwork,
    output,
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
  assertEquals(findNetworkFetchFailure(`noise\n${TLS_EOF}\n`), TLS_EOF);
  assert(
    findNetworkFetchFailure(
      "Error: Client network socket disconnected before secure TLS connection was established",
    ) !== undefined,
  );
  assert(
    findNetworkFetchFailure("Error: ERR_PNPM_TARBALL_FETCH_TARBALL") !==
      undefined,
  );
  assert(
    findNetworkFetchFailure(
      "GET https://registry.npmjs.org/a failed: read ECONNRESET",
    ) !== undefined,
  );
  assertEquals(findNetworkFetchFailure(LOCKFILE_ERROR), undefined);
  assertEquals(findNetworkFetchFailure(POSTINSTALL_LOCALHOST), undefined);
  assertEquals(findNetworkFetchFailure("ERR_PNPM_FETCH_404 GET"), undefined);
});

test("install network concurrency stays under the egress gateway cap", () => {
  assert(Number(CHECK_INSTALL_NETWORK_CONCURRENCY) < GATEWAY_MAX_OPEN);
});

test("the real pnpm 12.23.0 reads the install network concurrency the check sets", async () => {
  const project = await makeTempDir({ prefix: "check-install-concurrency-" });
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({
      name: "concurrency-probe",
      packageManager: "pnpm@12.23.0",
    }),
  );
  const read = (environment: Readonly<Record<string, string>>) =>
    execFileSync("pnpm", ["config", "get", "network-concurrency"], {
      cwd: project,
      env: { ...process.env, ...environment },
      encoding: "utf8",
    }).trim();
  assertEquals(
    read(CHECK_INSTALL_ENVIRONMENT),
    CHECK_INSTALL_NETWORK_CONCURRENCY,
  );
  assertEquals(
    read({ npm_config_network_concurrency: CHECK_INSTALL_NETWORK_CONCURRENCY }),
    "undefined",
  );
});

test("the backoff grows and stays at its last step", () => {
  const retry = { attempts: 4, backoffMs: [5, 20] };
  assertEquals([1, 2, 3].map((n) => installBackoffMs(retry, n)), [5, 20, 20]);
});

test("an install that fails on the network and then succeeds passes and marks each retry", async () => {
  const output = transcript();
  const { run, tries } = await installRun(2, TLS_EOF, output);
  try {
    const [observation] = completedResult(run.outcome).observations;
    assertEquals(
      [observation.result, observation.reason],
      ["passed", "verified"],
    );
    assertEquals(tries, 3);
    const marks = output.text().split("\n").filter((line) =>
      line.startsWith("[bakery] dependency install attempt")
    );
    assertEquals(marks.length, 2);
    assert(marks[0]!.includes("attempt 2 of 3") && marks[0]!.includes(TLS_EOF));
    assert(marks[1]!.includes("attempt 3 of 3"));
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
    assert(JSON.stringify(run.outcome.fault).includes("tls handshake eof"));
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

test("an install blocked from a host outside the allowed list is a failed check with a report, tried once", async () => {
  const { run, tries } = await installRun(99, BLOCKED_GIT_DEPENDENCY);
  try {
    const [observation] = completedResult(run.outcome).observations;
    assertEquals(
      [observation.result, observation.reason],
      ["failed", "blocked_host"],
    );
    assert(run.publications.length > 0);
    assertEquals(tries, 1);
  } finally {
    await disposeRun(run);
  }
});

test("an install whose postinstall cannot reach localhost is a failed check with a report, tried once", async () => {
  const { run, tries } = await installRun(99, POSTINSTALL_LOCALHOST);
  try {
    const [observation] = completedResult(run.outcome).observations;
    assertEquals(
      [observation.result, observation.reason, observation.exitCode],
      ["failed", "exit_nonzero", 1],
    );
    assert(run.publications.length > 0);
    assertEquals(tries, 1);
  } finally {
    await disposeRun(run);
  }
});
