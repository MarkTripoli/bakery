import { assert, assertEquals } from "../helpers/assert.ts";
import { join } from "node:path";
import {
  installationOf,
  readWorkerConfig,
  readWorkerLaunchPermissions,
  type WorkerConfig,
} from "../../apps/worker/src/config.ts";
import { awaitAgentInstallationChange } from "../../apps/worker/src/supervisor-installation.ts";
import {
  installedGitCheck,
  refreshDetectedAgents,
  refreshReadiness,
} from "../../apps/worker/src/supervisor-readiness.ts";
import { createSupervisorState } from "../../apps/worker/src/supervisor-state.ts";
import type { WorkerInventoryComponent } from "../../apps/worker/src/types.ts";
import { writeFileSync, chmodSync, rmSync } from "node:fs";
import process from "node:process";
import { makeTempDirSync } from "../helpers/temp.ts";
import { test } from "node:test";

type StateOptions = Parameters<typeof createSupervisorState>[0];

function emptyDirectory(): string {
  return makeTempDirSync({ prefix: "bakery-agent-change-" });
}

function install(directory: string, program: string): void {
  const path = join(directory, program);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
}

function linkedWorker(path: string): Record<string, string> {
  return {
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_STATE_DIR: "/tmp/bakery-agent-change-state",
    BAKERY_WORKER_CAPABILITIES: "git,shell,web,model",
    BAKERY_WORKER_AGENT_WORKSPACE: "/var/lib/bakery-worker/workspace",
    HOME: "/tmp/bakery-agent-change-home",
    PATH: path,
  };
}

function stateWith(options: Partial<StateOptions>) {
  return createSupervisorState({
    config: {} as WorkerConfig,
    client: {} as StateOptions["client"],
    registrationStore: {} as StateOptions["registrationStore"],
    spool: {} as StateOptions["spool"],
    sleep: () => Promise.resolve(),
    ...options,
  });
}

test("the launch may look for each agent that is not installed yet", () => {
  const bin = emptyDirectory();
  try {
    const permissions = readWorkerLaunchPermissions(
      linkedWorker(bin),
      process.cwd(),
    );
    for (const program of ["claude", "codex", "pi"]) {
      assert(permissions.read.includes(join(bin, program)), program);
    }
  } finally {
    rmSync(bin, { recursive: true });
  }
});

test("installing an agent restarts an idle worker once the change settles", async () => {
  const bin = emptyDirectory();
  try {
    const config = readWorkerConfig(linkedWorker(bin));
    let waits = 0;
    let claims = 0;
    const state = stateWith({
      config,
      sleep: () => {
        waits += 1;
        if (waits === 2) install(bin, "codex");
        return Promise.resolve();
      },
    });
    const restart = await awaitAgentInstallationChange(state, () => {
      claims += 1;
      return Promise.resolve(claims === 2);
    });
    assert(restart);
    assertEquals(waits, 4);
  } finally {
    rmSync(bin, { recursive: true });
  }
});

test("removing an agent changes what the worker found", () => {
  const bin = emptyDirectory();
  try {
    install(bin, "claude");
    const installation = readWorkerConfig(linkedWorker(bin)).agentInstallation!;
    rmSync(join(bin, "claude"));
    assert(
      installationOf(installation.searchPath, installation.programs) !==
        installation.found,
    );
  } finally {
    rmSync(bin, { recursive: true });
  }
});

test("a worker without an agent workspace never watches for agents", async () => {
  const env = linkedWorker(emptyDirectory());
  delete env.BAKERY_WORKER_AGENT_WORKSPACE;
  const state = stateWith({ config: readWorkerConfig(env) });
  assertEquals(
    await awaitAgentInstallationChange(state, () => Promise.resolve(true)),
    false,
  );
});

async function reportsFrom(
  refresh: (state: ReturnType<typeof stateWith>) => Promise<void>,
  config: Partial<WorkerConfig> = {},
): Promise<{
  reports: WorkerInventoryComponent[][];
  checks: string[];
  detections: number;
}> {
  const stateDir = emptyDirectory();
  try {
    const reports: WorkerInventoryComponent[][] = [];
    const checks: string[] = [];
    let detections = 0;
    const state = stateWith({
      config: {
        stateDir,
        spoolPath: join(stateDir, "spool.json"),
        capabilities: ["git", "model"],
        ...config,
      } as unknown as WorkerConfig,
      client: {
        reportInventory: (body: {
          components: WorkerInventoryComponent[];
          checks: { checkId: string; status: string }[];
        }) => {
          reports.push(body.components);
          checks.push(
            ...body.checks.filter((check) =>
              check.checkId.startsWith("capability:")
            ).map((check) => `${check.checkId} ${check.status}`),
          );
          return Promise.resolve({ value: { inventoryRevision: 2 } });
        },
      } as unknown as StateOptions["client"],
      executor: { execute: () => Promise.reject(new Error("UNUSED")) },
      agentDetection: {
        detect: () => {
          detections += 1;
          return Promise.resolve();
        },
        detectWhenDue: () => null,
        firstDetection: () => Promise.resolve(),
        inventoryComponents: () => [],
      },
    });
    state.registration = {
      registrationGeneration: 1,
    } as unknown as NonNullable<typeof state.registration>;
    state.readiness.inventoryRevision = 1;
    await refresh(state);
    return { reports, checks, detections };
  } finally {
    rmSync(stateDir, { recursive: true });
  }
}

test("a worker with no agent installed reports an empty inventory after a heartbeat", async () => {
  const { reports } = await reportsFrom((state) =>
    refreshReadiness(
      state,
      { inventoryRevision: 1, replayed: false },
      new AbortController().signal,
    )
  );
  assertEquals(reports, [[]]);
});

test("Check now looks again and reports before it finishes, even with no agent", async () => {
  const { reports, detections } = await reportsFrom((state) =>
    refreshDetectedAgents(state, new AbortController().signal)
  );
  assertEquals(detections, 1);
  assertEquals(reports, [[]]);
});

const afterHeartbeat = (state: ReturnType<typeof stateWith>) =>
  refreshReadiness(
    state,
    { inventoryRevision: 1, replayed: false },
    new AbortController().signal,
  );

const watched = { searchPath: "", programs: ["claude"], found: "" };

test("a linked worker with no agent says its model work cannot start", async () => {
  const { checks } = await reportsFrom(afterHeartbeat, {
    agentInstallation: watched,
  });
  assertEquals(checks, ["capability:model fail", "capability:git pass"]);
});

test("git is reported as installed, missing or unreadable by what the file says", async () => {
  const directory = emptyDirectory();
  try {
    install(directory, "git");
    const present = await installedGitCheck(join(directory, "git"));
    const absent = await installedGitCheck(join(directory, "missing"));
    const unreadable = await installedGitCheck(join(directory, "git", "git"));
    assertEquals(
      [present.status, absent.status, unreadable.status],
      ["pass", "fail", "unknown"],
    );
    assertEquals(absent.reason, "Git is not installed on this machine.");
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("a worker with no agent installed may read the git it reports on", () => {
  const bin = emptyDirectory();
  try {
    const permissions = readWorkerLaunchPermissions(
      linkedWorker(bin),
      process.cwd(),
    );
    assert(permissions.read.includes("/usr/bin/git"));
  } finally {
    rmSync(bin, { recursive: true });
  }
});

test("a worker that does not look for agents claims nothing about them", async () => {
  const { checks } = await reportsFrom(afterHeartbeat);
  assertEquals(checks, []);
});
