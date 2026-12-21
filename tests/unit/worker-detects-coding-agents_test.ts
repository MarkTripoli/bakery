import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import { join } from "node:path";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  AGENT_DETECTION_INTERVAL_MS,
  AGENT_DETECTION_JITTER_MS,
  AgentDetector,
  type AgentProbeTarget,
  REAL_SIGN_IN_CHECK_ARGS,
  REAL_SIGN_IN_CHECK_INTERVAL_MS,
  agentProbeTargets,
  type AgentProgramResult,
  type AgentProgramRunner,
  runAgentProgram,
} from "../../apps/worker/src/agent-detection.ts";
import { componentStatus } from "../../apps/worker/src/supervisor-readiness.ts";
import {
  MaintenanceExecutor,
  MaintenanceJournalStore,
} from "../../apps/worker/src/maintenance.ts";
import type {
  WorkerInventoryComponent,
  WorkerMaintenanceAssignment,
  WorkerMaintenanceReport,
} from "../../apps/worker/src/types.ts";
import { rm, writeFile, chmod } from "node:fs/promises";
import { test } from "node:test";
import { makeTempDir } from "../helpers/temp.ts";

type AgentKey = AgentProbeTarget["agentKey"];
type Call = { agentKey: AgentKey; args: string; keepFirstLine: boolean };

const SECRET_SHAPED = "sk-ant-oat01-not-a-real-token";

function target(agentKey: AgentKey): AgentProbeTarget {
  return {
    agentKey,
    executable: `/opt/agents/${agentKey}`,
    cwd: "/srv/agent-workspace",
    environment: { HOME: "/home/someone" },
  };
}

function exited(code: number, firstLine: string | null = null) {
  return { kind: "exited", code, firstLine } as const;
}

function scripted(
  answers: Record<string, AgentProgramResult>,
): { run: AgentProgramRunner; calls: Call[] } {
  const calls: Call[] = [];
  const run: AgentProgramRunner = (probe, args, keepFirstLine) => {
    const key = `${probe.agentKey}:${args.join(",")}`;
    calls.push({
      agentKey: probe.agentKey,
      args: args.join(","),
      keepFirstLine,
    });
    return Promise.resolve(answers[key] ?? { kind: "missing" });
  };
  return { run, calls };
}

const ALL_SIGNED_IN_ONE_OUT: Record<string, AgentProgramResult> = {
  "claude_code:--version": exited(0, "2.1.331 (Claude Code)"),
  "claude_code:auth,status": exited(0, SECRET_SHAPED),
  "codex:--version": exited(0, "codex-cli 0.160.0"),
  "codex:login,status": exited(1),
  "pi:--version": exited(0, "1.0.0"),
};

function byKey(components: readonly WorkerInventoryComponent[]) {
  return Object.fromEntries(
    components.map((component) => [component.componentKey, component]),
  );
}

function detector(
  answers: Record<string, AgentProgramResult>,
  options: { clock?: { value: number }; random?: () => number } = {},
) {
  const runner = scripted(answers);
  const clock = options.clock ?? { value: 0 };
  return {
    ...runner,
    clock,
    detector: new AgentDetector({
      targets: [target("claude_code"), target("codex"), target("pi")],
      run: runner.run,
      now: () => new Date("2026-11-28T12:00:00.000Z"),
      monotonicNow: () => clock.value,
      random: options.random ?? (() => 0),
    }),
  };
}

test("each installed agent reports its version, its sign-in state and the run that found it", async () => {
  const { detector: agents, calls } = detector(ALL_SIGNED_IN_ONE_OUT);
  await agents.detect("start");
  const components = agents.inventoryComponents();
  for (const component of components) {
    contractSchemas.WorkerInventoryComponent.parse(component);
  }
  const found = byKey(components);
  assertEquals(Object.keys(found).sort(), [
    "harness.claude",
    "harness.codex",
    "harness.pi",
  ]);
  assertEquals(
    components.map((component) => [
      component.componentKey,
      component.kind,
      component.actualVersion,
      component.installOwner,
      component.agentKey,
      component.signIn,
      component.detectionTrigger,
      component.observedAt,
    ]),
    [
      [
        "harness.claude",
        "harness",
        "2.1.331",
        "external",
        "claude_code",
        "signed_in",
        "start",
        "2026-11-28T12:00:00.000Z",
      ],
      [
        "harness.codex",
        "harness",
        "0.160.0",
        "external",
        "codex",
        "signed_out",
        "start",
        "2026-11-28T12:00:00.000Z",
      ],
      [
        "harness.pi",
        "harness",
        "1.0.0",
        "external",
        "pi",
        "unknown",
        "start",
        "2026-11-28T12:00:00.000Z",
      ],
    ],
  );
  assertEquals(found["harness.pi"]?.capabilities, []);
  assertEquals(found["harness.claude"]?.maintenanceSupport, {
    remoteLogin: "none",
    verbs: ["update_component"],
  });
  assertEquals(
    calls.filter((call) => call.agentKey === "pi").map((call) => call.args),
    ["--version"],
  );
});

test("only the version probe keeps a line of output; a sign-in probe keeps none of it", async () => {
  const { detector: agents, calls } = detector(ALL_SIGNED_IN_ONE_OUT);
  await agents.detect("start");
  for (const call of calls) {
    assertEquals(call.keepFirstLine, call.args === "--version", call.args);
  }
  assertFalse(JSON.stringify(agents.inventoryComponents()).includes("sk-ant"));
});

test("an agent whose program is not there is not reported and gets no sign-in probe", async () => {
  const { detector: agents, calls } = detector({
    "claude_code:--version": { kind: "missing" },
    "pi:--version": exited(0, "pi 0.31.2"),
  });
  await agents.detect("start");
  assertEquals(
    agents.inventoryComponents().map((component) => component.componentKey),
    ["harness.pi"],
  );
  assertEquals(
    calls.map((call) => `${call.agentKey}:${call.args}`),
    ["claude_code:--version", "codex:--version", "pi:--version"],
  );
});

test("a version that cannot be read reads unknown, and a sign-in answer that is not yes or no reads unknown", async () => {
  const { detector: agents } = detector({
    "claude_code:--version": { kind: "timed_out" },
    "claude_code:auth,status": exited(2),
    "codex:--version": exited(0, "no version here"),
    "codex:login,status": { kind: "timed_out" },
    "pi:--version": exited(3, "1.2.3"),
  });
  await agents.detect("refresh");
  assertEquals(
    agents.inventoryComponents().map((component) => [
      component.componentKey,
      component.actualVersion,
      component.signIn,
      component.detectionTrigger,
    ]),
    [
      ["harness.claude", "unknown", "unknown", "refresh"],
      ["harness.codex", "unknown", "unknown", "refresh"],
      ["harness.pi", "unknown", "unknown", "refresh"],
    ],
  );
});

test("detection runs at start, then every fifteen minutes plus jitter, and again on refresh", async () => {
  const clock = { value: 1_000 };
  const { detector: agents, calls } = detector(ALL_SIGNED_IN_ONE_OUT, {
    clock,
    random: () => 0.5,
  });
  assertEquals(AGENT_DETECTION_INTERVAL_MS, 60_000);
  assert(AGENT_DETECTION_JITTER_MS > 0);
  assert(AGENT_DETECTION_JITTER_MS <= 60_000);
  await agents.detectWhenDue();
  assertEquals(agents.inventoryComponents()[0]?.detectionTrigger, "start");
  const runs = () => calls.filter((call) => call.args === "--version").length;
  assertEquals(runs(), 3);
  const due = 1_000 + AGENT_DETECTION_INTERVAL_MS +
    Math.floor(AGENT_DETECTION_JITTER_MS * 0.5);
  clock.value = due - 1;
  assertEquals(agents.detectWhenDue(), null);
  assertEquals(runs(), 3);
  clock.value = due;
  await agents.detectWhenDue();
  assertEquals(runs(), 6);
  assertEquals(agents.inventoryComponents()[0]?.detectionTrigger, "schedule");
  assertEquals(agents.detectWhenDue(), null);
  await agents.detect("refresh");
  assertEquals(runs(), 9);
  assertEquals(agents.inventoryComponents()[0]?.detectionTrigger, "refresh");
  assertEquals(agents.detectWhenDue(), null);
});

test("a sign-in change is reported on the next scheduled tick", async () => {
  const clock = { value: 1_000 };
  const answers: Record<string, AgentProgramResult> = {
    ...ALL_SIGNED_IN_ONE_OUT,
  };
  const { detector: agents } = detector(answers, { clock });
  const claude = () => byKey(agents.inventoryComponents())["harness.claude"];
  await agents.detectWhenDue();
  assertEquals(claude()?.signIn, "signed_in");
  answers["claude_code:auth,status"] = exited(1);
  clock.value += AGENT_DETECTION_INTERVAL_MS - 1;
  assertEquals(agents.detectWhenDue(), null);
  assertEquals(claude()?.signIn, "signed_in");
  clock.value += AGENT_DETECTION_JITTER_MS + 1;
  await agents.detectWhenDue();
  assertEquals(claude()?.signIn, "signed_out");
  assertEquals(claude()?.detectionTrigger, "schedule");
  answers["claude_code:auth,status"] = exited(0);
  clock.value += AGENT_DETECTION_INTERVAL_MS + AGENT_DETECTION_JITTER_MS;
  await agents.detectWhenDue();
  assertEquals(claude()?.signIn, "signed_in");
});

test("a rejected Claude credential reads signed out although auth status exits 0, until the credential file changes", async () => {
  const fingerprint = { value: "100:10" as string | null };
  const runner = scripted(ALL_SIGNED_IN_ONE_OUT);
  const agents = new AgentDetector({
    targets: [target("claude_code"), target("codex")],
    run: runner.run,
    credentialFingerprint: (agentKey) =>
      agentKey === "claude_code" ? fingerprint.value : null,
    now: () => new Date("2026-11-28T12:00:00.000Z"),
    monotonicNow: () => 0,
    random: () => 0,
  });
  const signIn = (key: string) =>
    byKey(agents.inventoryComponents())[key]?.signIn;
  await agents.detect("start");
  assertEquals(signIn("harness.claude"), "signed_in");
  agents.markCredentialRejected("claude_code");
  await agents.detect("refresh");
  assertEquals(signIn("harness.claude"), "signed_out");
  await agents.detect("refresh");
  assertEquals(signIn("harness.claude"), "signed_out");
  fingerprint.value = "200:10";
  await agents.detect("refresh");
  assertEquals(signIn("harness.claude"), "signed_in");
  await agents.detect("refresh");
  assertEquals(signIn("harness.claude"), "signed_in");
});

test("a rejected Claude credential with no credential file stays signed out until a real sign-in check passes", async () => {
  const clock = { value: 0 };
  const realAnswers: Record<string, AgentProgramResult> = {
    [`claude_code:${REAL_SIGN_IN_CHECK_ARGS.join(",")}`]: {
      ...exited(0),
      lastLine: '{"type":"result","is_error":true,"result":"Invalid API key"}',
    },
  };
  const real = scripted(realAnswers);
  const agents = new AgentDetector({
    targets: [target("claude_code"), target("codex")],
    run: scripted(ALL_SIGNED_IN_ONE_OUT).run,
    realSignInRun: real.run,
    credentialFingerprint: () => null,
    now: () => new Date("2026-11-28T12:00:00.000Z"),
    monotonicNow: () => clock.value,
    random: () => 0,
  });
  const claudeSignIn = () =>
    byKey(agents.inventoryComponents())["harness.claude"]?.signIn;
  agents.markCredentialRejected("claude_code");
  await agents.detect("refresh");
  assertEquals(claudeSignIn(), "signed_out");
  assertEquals(real.calls.length, 0);
  clock.value += REAL_SIGN_IN_CHECK_INTERVAL_MS;
  await agents.detect("refresh");
  assertEquals(claudeSignIn(), "signed_out");
  assertEquals(real.calls.length, 1);
  await agents.detect("refresh");
  assertEquals(real.calls.length, 1);
  realAnswers[`claude_code:${REAL_SIGN_IN_CHECK_ARGS.join(",")}`] = exited(0);
  clock.value += REAL_SIGN_IN_CHECK_INTERVAL_MS;
  await agents.detect("refresh");
  assertEquals(claudeSignIn(), "signed_in");
  assertEquals(real.calls.length, 2);
  await agents.detect("refresh");
  assertEquals(claudeSignIn(), "signed_in");
  assertEquals(real.calls.length, 2);
});

test("a sign-in change or a fifteen-minute bucket changes the reported component status", () => {
  const base = {
    componentKey: "harness.claude",
    kind: "harness",
    actualVersion: "2.1.331",
    actualDigest: null,
    agentKey: "claude_code",
    signIn: "signed_in",
    detectionTrigger: "schedule",
    observedAt: "2026-11-28T12:00:00.000Z",
  } as unknown as WorkerInventoryComponent;
  const status = componentStatus(base);
  assertEquals(componentStatus({ ...base }), status);
  assert(componentStatus({ ...base, signIn: "signed_out" }) !== status);
  assertEquals(
    componentStatus({ ...base, observedAt: "2026-11-28T12:14:00.000Z" }),
    status,
  );
  assert(
    componentStatus({ ...base, observedAt: "2026-11-28T12:15:00.000Z" }) !==
      status,
  );
});

test("a run already under way is not started twice", async () => {
  const release = Promise.withResolvers<void>();
  let versionProbes = 0;
  const agents = new AgentDetector({
    targets: [target("pi")],
    run: async (_probe, args) => {
      if (args[0] === "--version") versionProbes += 1;
      await release.promise;
      return exited(0, "1.0.0");
    },
    monotonicNow: () => 0,
  });
  const first = agents.detectWhenDue();
  assert(first !== null);
  assertEquals(agents.detectWhenDue(), null);
  release.resolve();
  await first;
  assertEquals(versionProbes, 1);
});

test("first detection stays pending until the start run finishes, then the agents are there", async () => {
  const release = Promise.withResolvers<void>();
  const agents = new AgentDetector({
    targets: [target("pi")],
    run: async () => {
      await release.promise;
      return exited(0, "1.0.0");
    },
    monotonicNow: () => 0,
  });
  void agents.detect("start");
  let settled = false;
  const first = agents.firstDetection().then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assertFalse(settled);
  assertEquals(agents.inventoryComponents(), []);
  release.resolve();
  await first;
  assertEquals(agents.inventoryComponents()[0]?.agentKey, "pi");
  assertEquals(agents.inventoryComponents()[0]?.detectionTrigger, "start");
});

function refreshAssignment(): WorkerMaintenanceAssignment {
  return {
    operationId: crypto.randomUUID(),
    workerHostId: crypto.randomUUID(),
    credentialGeneration: 1,
    verb: "refresh_inventory",
    componentKey: null,
    targetVersion: null,
    targetDigest: null,
    expectedInventoryRevision: 1,
    fence: "1",
    deadlineAt: new Date(Date.now() + 600_000).toISOString(),
  } as WorkerMaintenanceAssignment;
}

test("a refresh_inventory request from the server detects the agents again before it is reported done", async () => {
  const stateDir = await makeTempDir({ prefix: "bakery-agent-refresh-" });
  try {
    const { detector: agents } = detector(ALL_SIGNED_IN_ONE_OUT);
    await agents.detect("start");
    const sent: WorkerMaintenanceReport[] = [];
    const maintenance = new MaintenanceExecutor({
      journal: await MaintenanceJournalStore.open(stateDir),
      adapters: [],
      refreshInventory: () => agents.detect("refresh"),
      report: (_operationId, body) => {
        assertEquals(
          agents.inventoryComponents()[0]?.detectionTrigger,
          "refresh",
        );
        sent.push(body);
        return Promise.resolve();
      },
      log: () => undefined,
    });
    await maintenance.accept([refreshAssignment()]);
    assertEquals(sent.map((report) => [report.phase, report.reason]), [
      ["succeeded", "inventory_refreshed"],
    ]);
  } finally {
    await rm(stateDir, { recursive: true });
  }
});

async function program(directory: string, name: string, body: string) {
  const path = join(directory, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

test("the real runner keeps an exit code and, only when asked, the first line", async () => {
  const directory = await makeTempDir({ prefix: "bakery-agent-run-" });
  try {
    const probe = (executable: string): AgentProbeTarget => ({
      agentKey: "pi",
      executable,
      cwd: directory,
      environment: { HOME: directory },
    });
    const version = await program(
      directory,
      "version",
      "echo 'fake 2.3.4'\necho second line",
    );
    const status = await program(
      directory,
      "status",
      `echo '${SECRET_SHAPED}'\nexit 1`,
    );
    const slow = await program(directory, "slow", "exec sleep 30");
    assertEquals(
      await runAgentProgram(probe(version), ["--version"], true),
      exited(0, "fake 2.3.4"),
    );
    assertEquals(
      await runAgentProgram(probe(status), ["status"], false),
      exited(1, null),
    );
    assertEquals(
      await runAgentProgram(
        probe(join(directory, "absent")),
        ["--version"],
        true,
      ),
      { kind: "missing" },
    );
    assertEquals(
      await runAgentProgram(
        probe(slow),
        ["--version"],
        true,
        new AbortController().signal,
        200,
      ),
      { kind: "timed_out" },
    );
    const stopping = new AbortController();
    const stopped = runAgentProgram(
      probe(slow),
      ["--version"],
      true,
      stopping.signal,
    );
    stopping.abort();
    assertEquals(await stopped, { kind: "missing" });
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("each enabled agent is probed with its own program, from the home it signs in under", () => {
  const targets = agentProbeTargets(
    [
      {
        name: "claude",
        executable: "/opt/claude/bin/claude",
        repository: "/srv/w",
      },
      { name: "codex", executable: "codex", repository: "/srv/w" },
      { name: "pi", executable: "pi", repository: "/srv/w" },
      { name: "mastra", executable: "mastra", repository: "/srv/w" },
    ],
    {
      home: "/home/owner",
      claudeConfigDir: "/home/owner/.claude",
      piAgentDir: "/home/owner/.pi/agent",
    },
  );
  assertEquals(
    targets.map((probe) => [probe.agentKey, probe.executable, probe.cwd]),
    [
      ["claude_code", "/opt/claude/bin/claude", "/home/owner"],
      ["codex", "codex", "/home/owner"],
      ["pi", "pi", "/home/owner"],
    ],
  );
  assertEquals(targets[0]?.environment, { HOME: "/home/owner" });
  assertEquals(targets[2]?.environment, {
    HOME: "/home/owner",
    PI_CODING_AGENT_DIR: "/home/owner/.pi/agent",
  });
});

test("a Claude folder set apart from the default is the one its status probe reads", () => {
  const [claude] = agentProbeTargets(
    [{ name: "claude", executable: "claude", repository: "/srv/w" }],
    { home: "/home/owner", claudeConfigDir: "/srv/claude-login" },
  );
  assertEquals(claude?.environment, {
    HOME: "/home/owner",
    CLAUDE_CONFIG_DIR: "/srv/claude-login",
  });
});

test("without a home the probe runs from the agent workspace", () => {
  const [pi] = agentProbeTargets(
    [{ name: "pi", executable: "pi", repository: "/srv/w" }],
    { home: undefined },
  );
  assertEquals([pi?.cwd, pi?.environment.HOME], ["/srv/w", "/srv/w"]);
});

test("stopping detection ends a probe under way and starts no further run", async () => {
  let seenSignal: AbortSignal | undefined;
  const started = Promise.withResolvers<void>();
  const agents = new AgentDetector({
    targets: [target("pi")],
    run: (_probe, _args, _keep, signal) => {
      seenSignal = signal;
      started.resolve();
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve({ kind: "missing" }), {
          once: true,
        })
      );
    },
    monotonicNow: () => 0,
  });
  const first = agents.detect("start");
  await started.promise;
  await agents.stop();
  await first;
  assertEquals(seenSignal?.aborted, true);
  assertEquals(agents.detectWhenDue(), null);
  await agents.detect("refresh");
  assertEquals(agents.inventoryComponents(), []);
});
