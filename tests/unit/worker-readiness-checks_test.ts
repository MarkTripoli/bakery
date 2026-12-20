import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  MaintenanceExecutor,
  MaintenanceJournalStore,
} from "../../apps/worker/src/maintenance.ts";
import {
  WORKER_COMPONENT_KEY,
  workerMaintenanceAdapters,
} from "../../apps/worker/src/maintenance-release.ts";
import { readMaintenanceRelease } from "../../apps/worker/src/config.ts";
import type {
  SupervisorAgentDetection,
  SupervisorMaintenance,
} from "../../apps/worker/src/supervisor-state.ts";
import { syntheticAuthSource } from "../helpers/harness-auth.ts";
import {
  CLAUDE_START_UNAVAILABLE_REASON,
  claudeAuthSourceAvailable,
  createClaudeHarnessExecutor,
} from "../../apps/worker/src/claude-harness.ts";
import { createScriptedHarnessExecutor } from "../../apps/worker/src/scripted-harness.ts";
import { createCodexHarnessExecutor } from "../../apps/worker/src/codex-harness.ts";
import { HARNESS_WORKTREE_DIRTY_REASON } from "../../apps/worker/src/harness-common.ts";
import { prepareScratchRepository } from "../helpers/harness.ts";
import {
  createReviewerExecutor,
  REVIEWER_LIMITS,
} from "../../apps/worker/src/reviewer.ts";
import { WORKER_STALE_AFTER_SECONDS } from "../../packages/persistence/src/constants.ts";
import {
  disposeRig,
  fakeClaude,
  initLine,
  recordingInner,
  resultLine,
  reviewerRig,
} from "../helpers/review-repair/worker-fixtures.ts";
import type { WorkerExecutor } from "../../apps/worker/src/executor.ts";
import {
  MAX_HEARTBEAT_INTERVAL_MS,
  readWorkerConfig,
  readWorkerLaunchPermissions,
} from "../../apps/worker/src/config.ts";
import { WorkerSupervisor } from "../../apps/worker/src/supervisor.ts";
import { READINESS_REFRESH_MS } from "../../apps/worker/src/supervisor-readiness.ts";
import { MACHINE_CHECK_IDS } from "../../apps/worker/src/machine-checks.ts";
import type {
  WorkerInventoryCheck,
  WorkerInventoryComponent,
} from "../../apps/worker/src/types.ts";
import {
  fastSleep,
  openRecoveryState,
  protocolEmptyResponse,
  protocolResponse,
  supervisorConfig,
  WorkerApiClient,
} from "../helpers/worker-execution/recovery-support.ts";
import {
  chmod,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import process from "node:process";
import { makeTempDir } from "../helpers/temp.ts";
import { test } from "node:test";

/** The capability checks of a report: the machine checks travel beside them (#70). */
function capabilityChecks(
  checks: readonly WorkerInventoryCheck[],
): WorkerInventoryCheck[] {
  return checks.filter((c) => c.checkId.startsWith("capability:"));
}

async function withDirectory<T>(
  work: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await makeTempDir({ prefix: "bakery-readiness-" });
  try {
    return await work(directory);
  } finally {
    await chmod(directory, 0o700).catch(() => undefined);
    await rm(directory, { recursive: true }).catch(() => undefined);
  }
}

test("claude auth predicate: regular credentials file is available", () =>
  withDirectory(async (directory) => {
    await writeFile(`${directory}/.credentials.json`, "{}");
    assert(await claudeAuthSourceAvailable(directory));
  }));

test("claude auth predicate: missing source is unavailable, not a throw", async () => {
  assertFalse(await claudeAuthSourceAvailable("/nonexistent/bakery-claude"));
  await withDirectory(async (directory) => {
    assertFalse(await claudeAuthSourceAvailable(directory));
  });
});

test("claude auth predicate: symlink and non-file entries are unavailable", () =>
  withDirectory(async (directory) => {
    await writeFile(`${directory}/real.json`, "{}");
    await symlink(
      `${directory}/real.json`,
      `${directory}/.credentials.json`,
    );
    assertFalse(await claudeAuthSourceAvailable(directory));
    await rm(`${directory}/.credentials.json`);
    await mkdir(`${directory}/.credentials.json`);
    assertFalse(await claudeAuthSourceAvailable(directory));
  }));

test("claude auth predicate: an unreadable directory is unavailable, not a throw", () =>
  withDirectory(async (directory) => {
    const inner = `${directory}/locked`;
    await mkdir(inner);
    await writeFile(`${inner}/.credentials.json`, "{}");
    await chmod(inner, 0o000);
    if (process.getuid?.() === 0) return;
    assertFalse(await claudeAuthSourceAvailable(inner));
  }));

async function stubClaude(
  directory: string,
  body: string,
): Promise<string> {
  const executable = `${directory}/stub-claude`;
  await writeFile(executable, `#!/bin/sh\n${body}\n`);
  await chmod(executable, 0o700);
  return executable;
}

const HEALTHY_CLAUDE = `printf '%s\\n' "$@" >> "$(dirname "$0")/calls.txt"
if [ "\${1:-}" = "--version" ]; then echo '2.1.0 (Claude Code)'; exit 0; fi
exit 9`;

test("claude harness fails capability:model with the start reason when claude exits non-zero", () =>
  withDirectory(async (directory) => {
    await writeFile(`${directory}/.credentials.json`, "{}");
    const executor = createClaudeHarnessExecutor({
      publishFor: () => {
        throw new Error("UNUSED");
      },
      repositoryFor: () => directory,
      authSourceDir: directory,
      claudeExecutable: await stubClaude(directory, "exit 1"),
    });
    const [model] = await executor.readinessChecks!();
    assertEquals(model.checkId, "capability:model");
    assertEquals(model.status, "fail");
    assertEquals(model.reason, CLAUDE_START_UNAVAILABLE_REASON);
    assertFalse((model.reason ?? "").includes(directory));
  }));

test("claude harness start check passes for a healthy binary and sends only --version", () =>
  withDirectory(async (directory) => {
    await writeFile(`${directory}/.credentials.json`, "{}");
    const executor = createClaudeHarnessExecutor({
      publishFor: () => {
        throw new Error("UNUSED");
      },
      repositoryFor: () => directory,
      authSourceDir: directory,
      claudeExecutable: await stubClaude(directory, HEALTHY_CLAUDE),
    });
    const [model] = await executor.readinessChecks!();
    assertEquals(model.status, "pass");
    assertEquals(model.reason, undefined);
    assertEquals(
      (await readFile(`${directory}/calls.txt`, "utf8")).trim(),
      "--version",
    );
  }));

test("claude harness start check fails when the binary cannot be spawned", () =>
  withDirectory(async (directory) => {
    await writeFile(`${directory}/.credentials.json`, "{}");
    const executor = createClaudeHarnessExecutor({
      publishFor: () => {
        throw new Error("UNUSED");
      },
      repositoryFor: () => directory,
      authSourceDir: directory,
      claudeExecutable: `${directory}/no-such-claude`,
    });
    const [model] = await executor.readinessChecks!();
    assertEquals(model.status, "fail");
    assertEquals(model.reason, CLAUDE_START_UNAVAILABLE_REASON);
  }));

test("claude harness reports capability:model from the auth predicate with a path-free reason", () =>
  withDirectory(async (directory) => {
    const executor = createClaudeHarnessExecutor({
      publishFor: () => {
        throw new Error("UNUSED");
      },
      repositoryFor: () => directory,
      authSourceDir: directory,
      claudeExecutable: await stubClaude(directory, HEALTHY_CLAUDE),
    });
    const missing = await executor.readinessChecks!();
    assertEquals(missing.length, 1);
    assertEquals(missing[0].checkId, "capability:model");
    assertEquals(missing[0].status, "fail");
    assertFalse((missing[0].reason ?? "").includes(directory));
    assert(Number.isFinite(Date.parse(missing[0].observedAt)));

    await writeFile(`${directory}/.credentials.json`, "{}");
    const present = await executor.readinessChecks!();
    assertEquals(present[0].status, "pass");
    assertEquals(present[0].reason, undefined);
  }));

test("wrapping executors delegate readiness checks; claude with an unavailable auth source adds a failing model check", async () => {
  const delegated: WorkerInventoryCheck = {
    checkId: "capability:other",
    checkVersion: "1",
    status: "pass",
    observedAt: new Date().toISOString(),
  };
  const inner: WorkerExecutor = {
    execute: () => Promise.reject(new Error("UNUSED")),
    readinessChecks: () => Promise.resolve([delegated]),
  };
  const scripted = createScriptedHarnessExecutor({
    dir: "/tmp/unused",
    inner,
    publishFor: () => {
      throw new Error("UNUSED");
    },
  });
  assertEquals(await scripted.readinessChecks!(), [delegated]);
  const claude = createClaudeHarnessExecutor({
    publishFor: () => {
      throw new Error("UNUSED");
    },
    repositoryFor: () => "/tmp/unused",
    authSourceDir: "/nonexistent/bakery-claude-auth",
    inner: scripted,
  });
  const claudeChecks = await claude.readinessChecks!();
  assertEquals(claudeChecks.length, 2);
  assertEquals(claudeChecks[0], delegated);
  assertEquals(claudeChecks[1].checkId, "capability:model");
  assertEquals(claudeChecks[1].status, "fail");
});

test("config: heartbeat interval is capped at 20 s and the auth dir reaches the grants", () => {
  const base = {
    BAKERY_ENV: "development",
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_CAPABILITIES: "model",
    HOME: "/home/example",
  };
  assertEquals(MAX_HEARTBEAT_INTERVAL_MS, 20_000);
  assertEquals(readWorkerConfig(base).heartbeatIntervalMs, 15_000);
  assertEquals(
    readWorkerConfig({ ...base, BAKERY_WORKER_HEARTBEAT_MS: "20000" })
      .heartbeatIntervalMs,
    20_000,
  );
  let rejected = false;
  try {
    readWorkerConfig({ ...base, BAKERY_WORKER_HEARTBEAT_MS: "20001" });
  } catch {
    rejected = true;
  }
  assert(rejected);

  const claude = {
    ...base,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/srv/repo",
  };
  assertEquals(
    readWorkerConfig(claude).claudeAuthSourceDir,
    "/home/example/.claude",
  );
  const override = { ...claude, BAKERY_CLAUDE_AUTH_SOURCE_DIR: "/srv/claude" };
  assertEquals(readWorkerConfig(override).claudeAuthSourceDir, "/srv/claude");
  const grants = readWorkerLaunchPermissions(override, "/repo");
  assert(grants.read.includes("/srv/claude"));
  assertFalse(grants.read.includes("/home/example/.claude"));
  assertEquals(readWorkerConfig(base).claudeAuthSourceDir, undefined);
});

type Harness = {
  supervisor: WorkerSupervisor;
  events: string[];
  reports: Record<string, unknown>[];
  claims: Record<string, unknown>[];
  heartbeats: () => number;
  clock: { value: number };
};

async function startHarness(
  directory: string,
  options: {
    checks: () => WorkerInventoryCheck[] | Promise<WorkerInventoryCheck[]>;
    revision: () => number;
    inventory: (
      body: Record<string, unknown>,
      attempt: number,
    ) => Response;
    stopWhen: (harness: Harness) => boolean;
    capabilities?: string[];
    maintenance?: SupervisorMaintenance;
    agentDetection?: SupervisorAgentDetection;
  },
): Promise<Harness> {
  const { registrationStore, spool } = await openRecoveryState(directory);
  const workerHostId = crypto.randomUUID();
  await registrationStore.saveRegistered("credential", {
    workerHostId,
    principalId: crypto.randomUUID(),
    status: "registered",
    registrationGeneration: 7,
    workerSessionId: crypto.randomUUID(),
    workerSessionGeneration: "1",
  });
  const events: string[] = [];
  const reports: Record<string, unknown>[] = [];
  const claims: Record<string, unknown>[] = [];
  let heartbeatCount = 0;
  const clock = { value: 1_000 };
  const holder: { current?: Harness } = {};
  const client = new WorkerApiClient({
    baseUrl: "http://127.0.0.1:8788",
    credential: "credential",
    fetcher: (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/heartbeat")) {
        heartbeatCount++;
        events.push("heartbeat");
        const response = protocolResponse({
          workerHostId,
          status: "accepted",
          receivedAt: new Date().toISOString(),
          pendingCommands: [],
          commandAcks: [],
          workerSessionId: crypto.randomUUID(),
          workerSessionGeneration: "1",
          serverTime: new Date().toISOString(),
          inventoryRevision: options.revision(),
        });
        queueMicrotask(() => {
          if (holder.current && options.stopWhen(holder.current)) {
            holder.current.supervisor.requestStop("TEST_COMPLETE");
          }
        });
        return Promise.resolve(response);
      }
      if (path.endsWith("/inventory")) {
        const body = JSON.parse(String(init?.body));
        reports.push(body);
        events.push("inventory");
        return Promise.resolve(options.inventory(body, reports.length));
      }
      if (path.endsWith("/claims")) {
        claims.push(JSON.parse(String(init?.body)));
        events.push("claim");
        return Promise.resolve(protocolEmptyResponse({ status: 204 }));
      }
      return Promise.reject(new Error(`UNEXPECTED_WORKER_PATH:${path}`));
    },
  });
  const executor: WorkerExecutor = {
    execute: () => Promise.reject(new Error("UNUSED")),
    readinessChecks: () => Promise.resolve(options.checks()),
  };
  const supervisor = new WorkerSupervisor({
    config: {
      ...supervisorConfig(directory),
      capabilities: options.capabilities ?? ["model", "shell"],
    },
    client,
    registrationStore,
    spool,
    executor,
    ...(options.maintenance ? { maintenance: options.maintenance } : {}),
    ...(options.agentDetection
      ? { agentDetection: options.agentDetection }
      : {}),
    sleep: fastSleep,
    monotonicNow: () => clock.value,
  });
  const harness: Harness = {
    supervisor,
    events,
    reports,
    claims,
    heartbeats: () => heartbeatCount,
    clock,
  };
  holder.current = harness;
  await supervisor.run();
  return harness;
}

function check(
  checkId: string,
  status: WorkerInventoryCheck["status"],
): WorkerInventoryCheck {
  return {
    checkId,
    checkVersion: "test-1",
    status,
    ...(status === "fail" ? { reason: "Fixed safe reason." } : {}),
    observedAt: new Date().toISOString(),
  };
}

function receipt(inventoryRevision: number, replayed = false): Response {
  return protocolResponse({
    inventoryRevision,
    readinessRevision: 1,
    acceptedComponents: 0,
    acceptedChecks: 1,
    replayed,
  });
}

test("supervisor holds claims until a report for the current revision is accepted", () =>
  withDirectory(async (directory) => {
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", "pass")],
      revision: () => 3,
      // First report is rejected (retryable); the second is accepted.
      inventory: (_body, attempt) =>
        attempt === 1
          ? protocolResponse(
            { code: "SERVICE_UNAVAILABLE", retryable: true },
            { status: 503 },
          )
          : receipt(3),
      stopWhen: (state) => state.claims.length >= 1,
    });
    const firstClaim = harness.events.indexOf("claim");
    assert(firstClaim > 0, "a claim happened");
    const acceptedReports = harness.events.slice(0, firstClaim).filter((
      event,
    ) => event === "inventory").length;
    assertEquals(acceptedReports, 2, "claim only after the retried report");
    assertEquals(harness.reports[0].expectedInventoryRevision, 3);
    assertEquals(harness.reports[0].hostGeneration, 7);
    assertEquals(harness.reports[0].components, []);
    assertEquals(harness.reports.length >= 2, true);
    assert(harness.reports[0].reportId !== harness.reports[1].reportId);
  }));

test("supervisor never requests a capability whose local check fails", () =>
  withDirectory(async (directory) => {
    const harness = await startHarness(directory, {
      checks: () => [
        check("capability:model", "fail"),
        check("capability:not-configured", "fail"),
      ],
      revision: () => 1,
      inventory: () => receipt(1),
      stopWhen: (state) => state.claims.length >= 1,
    });
    assertEquals(harness.claims[0].capabilities, ["shell"]);
    // Only checks for configured capabilities are reported, beside the five
    // machine checks the server requires.
    const reportedChecks = harness.reports[0]
      .checks as WorkerInventoryCheck[];
    assertEquals(
      capabilityChecks(reportedChecks).map((c) => c.checkId),
      ["capability:model"],
    );
    assertEquals(
      reportedChecks.map((c) => c.checkId).filter((id) =>
        !id.startsWith("capability:")
      ),
      [...MACHINE_CHECK_IDS],
    );
  }));

test("supervisor reports on change and refreshes every 150 s, not every heartbeat", () =>
  withDirectory(async (directory) => {
    let status: WorkerInventoryCheck["status"] = "pass";
    let revision = 2;
    let step = 0;
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", status)],
      revision: () => revision,
      inventory: (body) => receipt(Number(body.expectedInventoryRevision)),
      stopWhen: (state) => {
        const beats = state.heartbeats();
        // Advance the scenario after each stable stretch of heartbeats.
        if (beats === 6 && step === 0) {
          step = 1;
          state.clock.value += READINESS_REFRESH_MS - 1;
        } else if (beats === 12 && step === 1) {
          step = 2;
          state.clock.value += 1; // exactly the refresh interval
        } else if (beats === 18 && step === 2) {
          step = 3;
          status = "fail";
        } else if (beats === 24 && step === 3) {
          step = 4;
          revision = 3;
        }
        return beats >= 30;
      },
    });
    // 1 first report, 2 after the 150 s refresh, 3 on status change,
    // 4 on revision change. No report on the stable heartbeats between.
    assertEquals(harness.reports.length, 4);
    const revisions = harness.reports.map((r) => r.expectedInventoryRevision);
    assertEquals(revisions, [2, 2, 2, 3]);
    const statuses = harness.reports.map((r) =>
      capabilityChecks(r.checks as WorkerInventoryCheck[])[0].status
    );
    assertEquals(statuses, ["pass", "pass", "fail", "fail"]);
  }));

test("supervisor re-bases on STATE_CONFLICT using the next heartbeat revision", () =>
  withDirectory(async (directory) => {
    let revision = 5;
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", "pass")],
      revision: () => revision,
      inventory: (body, attempt) => {
        if (attempt === 1) {
          // Another writer bumped the revision between heartbeat and report.
          revision = 6;
          return protocolResponse(
            { code: "STATE_CONFLICT", retryable: false },
            { status: 409 },
          );
        }
        return receipt(Number(body.expectedInventoryRevision));
      },
      stopWhen: (state) => state.claims.length >= 1,
    });
    assertEquals(harness.reports[0].expectedInventoryRevision, 5);
    assertEquals(harness.reports[1].expectedInventoryRevision, 6);
    const firstClaim = harness.events.indexOf("claim");
    assertEquals(
      harness.events.slice(0, firstClaim).filter((e) => e === "inventory")
        .length,
      2,
    );
  }));

test("a machine whose Claude start check fails reports the start reason and is not asked for model work", () =>
  withDirectory(async (directory) => {
    await writeFile(`${directory}/.credentials.json`, "{}");
    const claude = createClaudeHarnessExecutor({
      publishFor: () => {
        throw new Error("UNUSED");
      },
      repositoryFor: () => directory,
      authSourceDir: directory,
      claudeExecutable: await stubClaude(directory, "exit 1"),
    });
    const harness = await startHarness(directory, {
      checks: () => claude.readinessChecks!(),
      revision: () => 1,
      inventory: () => receipt(1),
      capabilities: ["git", "model"],
      stopWhen: (state) => state.claims.length >= 1,
    });
    const [model] = capabilityChecks(
      harness.reports[0].checks as WorkerInventoryCheck[],
    );
    assertEquals(model.checkId, "capability:model");
    assertEquals(model.status, "fail");
    assertEquals(model.reason, CLAUDE_START_UNAVAILABLE_REASON);
    assertEquals(harness.claims[0].capabilities, ["git"]);
  }));

test("a dirty harness clone reports a needs-attention git check and drops git from claims", () =>
  withDirectory(async (directory) => {
    const scratch = await prepareScratchRepository("bakery-readiness-dirty-");
    await mkdir(`${scratch.dir}/state`, { recursive: true });
    await writeFile(`${scratch.dir}/untracked-work.txt`, "kept\n");
    const codex = createCodexHarnessExecutor({
      publishFor: () => {
        throw new Error("UNUSED");
      },
      repositoryFor: () => scratch.dir,
      repository: scratch.dir,
      stateDir: `${scratch.dir}/state`,
      authSourceDir: syntheticAuthSource("auth.json"),
      codexExecutable: `${scratch.dir}/fake-codex`,
    });
    const harness = await startHarness(directory, {
      checks: () => codex.readinessChecks!(),
      revision: () => 1,
      inventory: () => receipt(1),
      capabilities: ["git", "model"],
      stopWhen: (state) => state.claims.length >= 1,
    });
    const reported = capabilityChecks(
      harness.reports[0].checks as WorkerInventoryCheck[],
    );
    assertEquals(reported.length, 1);
    assertEquals(reported[0].checkId, "capability:git");
    assertEquals(reported[0].status, "fail");
    assertEquals(reported[0].reason, HARNESS_WORKTREE_DIRTY_REASON);
    assertFalse((reported[0].reason ?? "").includes(scratch.dir));
    assertEquals(harness.claims[0].capabilities, ["model"]);
  }));

/**
 * Claims of a host that runs the independent reviewer: `reviewer` is requested
 * only when it is enrolled and its readiness check passes, so a host that
 * cannot review never asks for a review job (issue #94).
 */
async function reviewerClaims(
  capabilities: string[],
  options: { credentials: boolean; cli: boolean },
): Promise<{ reported: WorkerInventoryCheck[]; claimed: unknown }> {
  const rig = await reviewerRig();
  try {
    const fake = await fakeClaude(rig.repository.aux, [
      initLine(),
      resultLine({ structured_output: { findings: [] } }),
    ]);
    if (!options.credentials) {
      await rm(`${rig.authDir}/.credentials.json`);
    }
    const reviewer = createReviewerExecutor({
      inner: recordingInner(),
      repository: rig.repository.dir,
      stateDir: rig.stateDir,
      claude: {
        authSourceDir: rig.authDir,
        claudeExecutable: options.cli
          ? fake.executable
          : `${rig.repository.aux}/no-such-claude`,
      },
      limits: { readinessFailMs: 0 },
    });
    await reviewer.readinessChecks!();
    return await withDirectory(async (directory) => {
      const harness = await startHarness(directory, {
        checks: () => reviewer.readinessChecks!(),
        revision: () => 1,
        inventory: () => receipt(1),
        capabilities,
        stopWhen: (state) => state.claims.length >= 1,
      });
      return {
        reported: (harness.reports[0]?.checks ?? []) as WorkerInventoryCheck[],
        claimed: harness.claims[0].capabilities,
      };
    });
  } finally {
    await disposeRig(rig);
  }
}

test("an enrolled reviewer with a runnable CLI and a credential requests the reviewer capability", async () => {
  const { reported, claimed } = await reviewerClaims(
    ["model", "reviewer"],
    { credentials: true, cli: true },
  );
  assertEquals(capabilityChecks(reported).map((c) => [c.checkId, c.status]), [
    ["capability:reviewer", "pass"],
  ]);
  assertEquals(claimed, ["model", "reviewer"]);
});

test("a reviewer host whose CLI keeps failing stops requesting the reviewer capability", async () => {
  const { reported, claimed } = await reviewerClaims(
    ["model", "reviewer"],
    { credentials: true, cli: false },
  );
  const [reviewer] = capabilityChecks(reported);
  assertEquals(reviewer.checkId, "capability:reviewer");
  assertEquals(reviewer.status, "fail");
  assertFalse((reviewer.reason ?? "").includes("/"));
  assertEquals(claimed, ["model"]);
});

test("a reviewer host with a missing workspace folder names it instead of blaming Claude Code", async () => {
  const rig = await reviewerRig();
  try {
    const fake = await fakeClaude(rig.repository.aux, [
      initLine(),
      resultLine({ structured_output: { findings: [] } }),
    ]);
    const absent = `${rig.repository.aux}/no-such-workspace`;
    const reviewer = createReviewerExecutor({
      inner: recordingInner(),
      repository: absent,
      stateDir: rig.stateDir,
      claude: { authSourceDir: rig.authDir, claudeExecutable: fake.executable },
      limits: { readinessFailMs: 0 },
    });
    const [check] = await reviewer.readinessChecks!();
    assertEquals(check.status, "fail");
    assertEquals(
      check.reason,
      `The agent workspace folder ${absent} does not exist. Clone the repository there, then check again.`,
    );
    assertFalse((check.reason ?? "").includes("not runnable"));
  } finally {
    await disposeRig(rig);
  }
});

test("a hung reviewer probe plus one heartbeat interval stays under the stale limit", () => {
  assert(
    REVIEWER_LIMITS.probeWaitMs + MAX_HEARTBEAT_INTERVAL_MS <
      WORKER_STALE_AFTER_SECONDS * 1000,
  );
});

test("a reviewer host that is not signed in leaves the failure to the model access check", async () => {
  const { reported, claimed } = await reviewerClaims(
    ["model", "reviewer"],
    { credentials: false, cli: true },
  );
  const [reviewer] = capabilityChecks(reported);
  assertEquals(reviewer.checkId, "capability:reviewer");
  assertEquals(reviewer.status, "not_applicable");
  assertFalse((reviewer.reason ?? "").includes("/"));
  assertEquals(claimed, ["model", "reviewer"]);
});

test("a host that does not enroll reviewer never requests it, whatever its executor can do", async () => {
  const { claimed } = await reviewerClaims(
    ["model", "git"],
    { credentials: true, cli: true },
  );
  assertEquals(claimed, ["model", "git"]);
});

test("with a release root configured the inventory report carries the worker's own release", () =>
  withDirectory(async (directory) => {
    const bytes = new TextEncoder().encode("bakery worker 1.0");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const source = join(directory, "source", digest);
    await mkdir(source, { recursive: true });
    await writeFile(join(source, "artifact"), bytes);
    await writeFile(
      join(source, "release.json"),
      JSON.stringify({ version: "1.0.0", stateFormat: 1 }),
    );
    const adapters = workerMaintenanceAdapters({
      maintenanceRelease: readMaintenanceRelease({
        BAKERY_WORKER_RELEASE_ROOT: join(directory, "release"),
        BAKERY_WORKER_RELEASE_SOURCE_DIR: join(directory, "source"),
      }),
    });
    await adapters[0]!.switchTo(
      await adapters[0]!.stage({ digest, version: null }),
    );
    const maintenance = new MaintenanceExecutor({
      journal: await MaintenanceJournalStore.open(join(directory, "mstate")),
      adapters,
      report: () => Promise.resolve(),
      log: () => undefined,
    });
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", "pass")],
      revision: () => 3,
      inventory: () => receipt(4),
      stopWhen: (state) => state.reports.length >= 1,
      maintenance,
    });
    const components = harness.reports[0]?.components as Record<
      string,
      unknown
    >[];
    assertEquals(components.length, 1);
    assertEquals(components[0]?.componentKey, WORKER_COMPONENT_KEY);
    assertEquals(components[0]?.installOwner, "bakery");
    assertEquals(components[0]?.kind, "worker");
    assertEquals(components[0]?.actualDigest, digest);
    assertEquals(components[0]?.actualVersion, "1.0.0");
    assertEquals(
      (components[0]?.maintenanceSupport as { verbs: string[] }).verbs
        .includes("update_component"),
      true,
    );
  }));

function detectedClaude(
  observedAt: string,
  signIn: "signed_in" | "signed_out",
): WorkerInventoryComponent {
  return {
    componentKey: "harness.claude",
    kind: "harness",
    actualVersion: "2.1.331",
    installOwner: "external",
    adapterVersion: "agent-detection-1",
    observedAt,
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
    agentKey: "claude_code",
    signIn,
    detectionTrigger: "start",
  };
}

test("the inventory report carries each detected coding agent, and asks for a detection run on every accepted heartbeat", () =>
  withDirectory(async (directory) => {
    let asked = 0;
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", "pass")],
      revision: () => 3,
      inventory: () => receipt(3),
      stopWhen: (state) => state.reports.length >= 1,
      agentDetection: {
        detect: () => Promise.resolve(),
        inventoryComponents: () => [
          detectedClaude("2026-11-28T12:00:00.000Z", "signed_in"),
        ],
        detectWhenDue: () => {
          asked += 1;
          return null;
        },
        firstDetection: () => Promise.resolve(),
      },
    });
    assertEquals(harness.reports[0]?.components, [
      detectedClaude("2026-11-28T12:00:00.000Z", "signed_in"),
    ]);
    assert(asked >= 1, "detection was asked to run when due");
  }));

test("a new detection result is reported on the next heartbeat even when no check changed", () =>
  withDirectory(async (directory) => {
    let current = detectedClaude("2026-11-28T12:00:00.000Z", "signed_in");
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", "pass")],
      revision: () => 3,
      inventory: (_body, attempt) => {
        if (attempt === 1) {
          current = detectedClaude("2026-11-28T12:15:00.000Z", "signed_out");
        }
        return receipt(3);
      },
      stopWhen: (state) => state.reports.length >= 2 || state.heartbeats() > 12,
      agentDetection: {
        detect: () => Promise.resolve(),
        inventoryComponents: () => [current],
        detectWhenDue: () => null,
        firstDetection: () => Promise.resolve(),
      },
    });
    assertEquals(harness.reports.length, 2);
    const second = harness.reports[1]
      ?.components as WorkerInventoryComponent[];
    assertEquals(second[0]?.signIn, "signed_out");
    assertEquals(second[0]?.observedAt, "2026-11-28T12:15:00.000Z");
  }));

test("the first inventory report waits for the start detection, so a restart never reports the agents missing", () =>
  withDirectory(async (directory) => {
    let detected: WorkerInventoryComponent[] = [];
    const harness = await startHarness(directory, {
      checks: () => [check("capability:model", "pass")],
      revision: () => 3,
      inventory: () => receipt(3),
      stopWhen: (state) => state.reports.length >= 1,
      agentDetection: {
        detect: () => Promise.resolve(),
        inventoryComponents: () => detected,
        detectWhenDue: () => null,
        firstDetection: async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          detected = [
            detectedClaude("2026-11-28T12:00:00.000Z", "signed_in"),
          ];
        },
      },
    });
    assertEquals(harness.reports[0]?.components, [
      detectedClaude("2026-11-28T12:00:00.000Z", "signed_in"),
    ]);
  }));
