import { test } from "node:test";
import { assertEquals, assertFalse } from "../helpers/assert.ts";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  MaintenanceExecutor,
  MaintenanceJournalStore,
} from "../../apps/worker/src/maintenance.ts";
import {
  type AgentCommandRunner,
  agentUpdateAdapters,
  agentVersionDigest,
  createAgentUpdateAdapter,
} from "../../apps/worker/src/agent-maintenance.ts";
import type { AgentProbeTarget } from "../../apps/worker/src/agent-detection.ts";
import type {
  WorkerMaintenanceAssignment,
  WorkerMaintenanceReport,
} from "../../apps/worker/src/types.ts";

type FakeAgent = {
  version: string;
  afterUpdate: string | null;
  updateExit: number;
  calls: string[][];
};

function fakeRunner(agent: FakeAgent): AgentCommandRunner {
  return (_target, args) => {
    agent.calls.push([...args]);
    if (args[0] === "--version") {
      return Promise.resolve({
        kind: "exited",
        code: 0,
        firstLine: `${agent.version} (Claude Code)`,
      });
    }
    if (agent.updateExit === 0 && agent.afterUpdate !== null) {
      agent.version = agent.afterUpdate;
    }
    return Promise.resolve({
      kind: "exited",
      code: agent.updateExit,
      firstLine: agent.updateExit === 0
        ? "updated"
        : "EACCES: permission denied",
    });
  };
}

function target(agentKey: "claude_code" | "codex" | "pi"): AgentProbeTarget & {
  agentKey: "claude_code" | "codex" | "pi";
} {
  return {
    agentKey,
    executable: `/opt/agents/${agentKey}`,
    cwd: "/home/person",
    environment: { HOME: "/home/person" },
  };
}

let fence = 100;
function update(
  componentKey: string,
  targetVersion: string,
): WorkerMaintenanceAssignment {
  fence += 1;
  return {
    operationId: crypto.randomUUID(),
    workerHostId: crypto.randomUUID(),
    credentialGeneration: 1,
    verb: "update_component",
    componentKey,
    targetVersion,
    expectedInventoryRevision: 1,
    fence: String(fence),
    deadlineAt: new Date(Date.now() + 600_000).toISOString(),
  } as WorkerMaintenanceAssignment;
}

async function withExecutor(
  adapters: Parameters<typeof agentUpdateAdapters>[0],
  agent: FakeAgent,
  work: (
    executor: MaintenanceExecutor,
    sent: WorkerMaintenanceReport[],
  ) => Promise<void>,
): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), "bakery-agent-update-"));
  const sent: WorkerMaintenanceReport[] = [];
  try {
    const executor = new MaintenanceExecutor({
      journal: await MaintenanceJournalStore.open(stateDir),
      adapters: agentUpdateAdapters(adapters, fakeRunner(agent)),
      sleep: () => Promise.resolve(),
      log: () => undefined,
      report: (_operationId, body) => {
        contractSchemas.WorkerMaintenanceReport.parse(body);
        sent.push(body);
        return Promise.resolve();
      },
    });
    await work(executor, sent);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
}

function phases(sent: WorkerMaintenanceReport[]): string[] {
  return sent.map((body) => `${body.phase}:${body.reason ?? ""}`);
}

test("an update runs the agent's own updater and succeeds when the new version reads back", () => {
  const agent: FakeAgent = {
    version: "2.1.41",
    afterUpdate: "2.1.50",
    updateExit: 0,
    calls: [],
  };
  return withExecutor(
    [target("claude_code")],
    agent,
    async (executor, sent) => {
      await executor.accept([update("harness.claude", "2.1.50")]);
      assertEquals(phases(sent), ["applying:", "succeeded:"]);
      assertEquals(sent[1]?.installedVersion, "2.1.50");
      assertEquals(
        sent[1]?.installedDigest,
        agentVersionDigest("claude_code", "2.1.50"),
      );
      assertEquals(agent.calls.filter((args) => args[0] !== "--version"), [[
        "install",
        "2.1.50",
      ]]);
      assertFalse(executor.claimsClosed());
    },
  );
});

test("a failed updater reports why and leaves the machine claiming", () => {
  const agent: FakeAgent = {
    version: "0.50.0",
    afterUpdate: null,
    updateExit: 1,
    calls: [],
  };
  return withExecutor([target("codex")], agent, async (executor, sent) => {
    await executor.accept([update("harness.codex", "0.64.0")]);
    assertEquals(phases(sent), ["applying:", "failed:update_failed"]);
    assertEquals(sent[1]?.diagnostic, "exit 1: EACCES: permission denied");
    assertEquals(sent[1]?.installedVersion, "0.50.0");
    assertEquals(agent.calls.filter((args) => args[0] !== "--version"), [[
      "update",
    ]]);
    assertFalse(executor.claimsClosed());
  });
});

test("an updater that leaves an older version fails as a version mismatch", () => {
  const agent: FakeAgent = {
    version: "0.60.0",
    afterUpdate: "0.61.0",
    updateExit: 0,
    calls: [],
  };
  return withExecutor([target("pi")], agent, async (executor, sent) => {
    await executor.accept([update("harness.pi", "0.73.1")]);
    assertEquals(phases(sent), ["applying:", "failed:version_mismatch"]);
    assertEquals(sent[1]?.diagnostic, "expected 0.73.1, found 0.61.0");
    assertFalse(executor.claimsClosed());
  });
});

test("an update that lands an unsupported version fails without closing claims", () => {
  const agent: FakeAgent = {
    version: "2.1.7",
    afterUpdate: "2.0.0",
    updateExit: 0,
    calls: [],
  };
  return withExecutor(
    [target("claude_code")],
    agent,
    async (executor, sent) => {
      await executor.accept([update("harness.claude", "2.0.0")]);
      assertEquals(phases(sent).at(-1), "failed:unsupported_after_update");
      assertFalse(executor.claimsClosed());
    },
  );
});

test("an agent adapter only updates and reports no inventory of its own", async () => {
  const agent: FakeAgent = {
    version: "2.1.7",
    afterUpdate: null,
    updateExit: 0,
    calls: [],
  };
  const adapter = createAgentUpdateAdapter(
    target("claude_code"),
    fakeRunner(agent),
  );
  assertEquals(
    (["update_component", "install_component", "remove_component"] as const)
      .map((verb) => adapter.supports(verb)),
    [true, false, false],
  );
  await withExecutor([target("claude_code")], agent, async (executor) => {
    assertEquals(
      await executor.inventoryComponents(new Date().toISOString()),
      [],
    );
  });
});

test("a real updater that fails on stderr after stdout chatter reports the stderr line", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bakery-agent-script-"));
  const script = join(dir, "codex");
  await writeFile(
    script,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "codex-cli 0.50.0"; exit 0; fi',
      'echo "Checking for updates..."',
      `echo "${"x".repeat(200)}"`,
      'echo "EACCES: permission denied, mkdir /opt/agent" >&2',
      "exit 1",
      "",
    ].join("\n"),
  );
  await chmod(script, 0o755);
  const stateDir = join(dir, "state");
  const sent: WorkerMaintenanceReport[] = [];
  try {
    const executor = new MaintenanceExecutor({
      journal: await MaintenanceJournalStore.open(stateDir),
      adapters: agentUpdateAdapters([{
        agentKey: "codex",
        executable: script,
        cwd: dir,
        environment: { HOME: dir },
      }]),
      sleep: () => Promise.resolve(),
      log: () => undefined,
      report: (_operationId, body) => {
        contractSchemas.WorkerMaintenanceReport.parse(body);
        sent.push(body);
        return Promise.resolve();
      },
    });
    await executor.accept([update("harness.codex", "0.64.0")]);
    assertEquals(phases(sent), ["applying:", "failed:update_failed"]);
    assertEquals(
      sent[1]?.diagnostic,
      "exit 1: EACCES: permission denied, mkdir /opt/agent",
    );
    assertEquals(sent[1]?.installedVersion, "0.50.0");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a target that is not a plain version is refused before any updater runs", async () => {
  for (const wanted of ["--help", "latest"]) {
    const agent: FakeAgent = {
      version: "2.1.41",
      afterUpdate: "2.1.50",
      updateExit: 0,
      calls: [],
    };
    await withExecutor(
      [target("claude_code")],
      agent,
      async (executor, sent) => {
        await executor.accept([update("harness.claude", wanted)]);
        assertEquals(phases(sent).at(-1), "failed:invalid_target_version");
        assertEquals(
          agent.calls.filter((args) => args[0] !== "--version"),
          [],
        );
      },
    );
  }
});
