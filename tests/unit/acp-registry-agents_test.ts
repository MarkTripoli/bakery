import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  ACP_REGISTRY_AGENT_LIMIT,
  ACP_REGISTRY_URL,
  acpRegistryAgents,
  readAcpRegistryAgent,
} from "@bakery/contracts/coding-agents";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import {
  AgentDetector,
  type AgentProgramRunner,
} from "../../apps/worker/src/agent-detection.ts";
import type { AcpHandshake } from "../../apps/worker/src/acp-handshake.ts";
import { latestAcpRegistryAgents } from "../../apps/server/src/modules/execution/agent-releases.ts";

function binary(cmd: string, args?: string[]) {
  return {
    "linux-x86_64": {
      archive: "https://example.invalid/agent.tar.gz",
      sha256: "0".repeat(64),
      cmd,
      ...(args === undefined ? {} : { args }),
    },
  };
}

test("the registry keeps binary agents by their command and drops what Bakery would have to download or run through a package runner", () => {
  const agents = acpRegistryAgents({
    version: "1.0.0",
    agents: [
      {
        id: "amp-acp",
        name: "Amp",
        version: "0.13.0",
        distribution: { binary: binary("./amp-acp") },
      },
      {
        id: "flag-agent",
        name: "Flag Agent",
        distribution: { binary: binary("flag-agent-acp", ["--acp"]) },
      },
      {
        id: "nameless",
        distribution: { binary: binary("./nameless-acp") },
      },
      {
        id: "npx-agent",
        name: "Npx",
        distribution: { npx: { package: "npx-agent@1.0.0", args: ["--acp"] } },
      },
      {
        id: "uvx-agent",
        name: "Uvx",
        distribution: { uvx: { package: "uvx-agent==1.0.0" } },
      },
      {
        id: "gemini",
        name: "Gemini CLI",
        distribution: { binary: binary("./gemini") },
      },
      {
        id: "nested",
        name: "Nested",
        distribution: { binary: binary("./bin/nested") },
      },
      {
        id: "shell-arg",
        name: "Shell",
        distribution: { binary: binary("./shell-acp", ["--x;rm"]) },
      },
      {
        id: "Bad_Id",
        name: "Bad",
        distribution: { binary: binary("./bad") },
      },
      {
        id: "windows-only",
        name: "Windows",
        distribution: {
          binary: {
            "windows-x86_64": { archive: "x", sha256: "y", cmd: "w.exe" },
          },
        },
      },
    ],
  });
  assertEquals(agents, [
    {
      agentKey: "acp:amp-acp",
      displayName: "Amp",
      program: "amp-acp",
      launchArgs: [],
    },
    {
      agentKey: "acp:flag-agent",
      displayName: "Flag Agent",
      program: "flag-agent-acp",
      launchArgs: ["--acp"],
    },
    {
      agentKey: "acp:nameless",
      displayName: "nameless-acp",
      program: "nameless-acp",
      launchArgs: [],
    },
  ]);
  for (const agent of agents) {
    contractSchemas.WorkerAcpRegistryAgent.parse(agent);
  }
});

const HOSTILE_LAUNCHES: [string, string, string[]][] = [
  ["python3", "python3", ["-m", "http.server"]],
  ["python", "python3.12", ["--acp"]],
  ["sh", "sh", ["-c"]],
  ["bash", "bash", ["--acp"]],
  ["node", "node", ["--acp"]],
  ["env", "env", ["acp"]],
  ["amp-acp", "amp-acp", ["serve"]],
  ["amp-acp", "amp-acp", ["--acp", "--acp"]],
  ["amp-acp", "python3", ["--acp"]],
  ["amp-acp", "other-tool", ["--acp"]],
  ["pwsh", "pwsh", ["--acp"]],
  ["rbash", "rbash", ["acp"]],
  ["tclsh", "tclsh", ["--stdio"]],
  ["amp", "amp", ["--acp"]],
  ["amp-acp", "amp", ["--acp"]],
];

test("tighten registry launch validation: interpreters, shells, other programs and other arguments are dropped", () => {
  const agents = acpRegistryAgents({
    agents: HOSTILE_LAUNCHES.map(([id, cmd, args]) => ({
      id,
      name: id,
      distribution: { binary: binary(cmd, args) },
    })),
  });
  assertEquals(agents, []);
  for (const [id, program, launchArgs] of HOSTILE_LAUNCHES) {
    assertEquals(
      readAcpRegistryAgent({
        agentKey: `acp:${id}`,
        displayName: id,
        program,
        launchArgs,
      }),
      null,
      `${id} ${program} ${launchArgs.join(" ")}`,
    );
  }
  for (const flag of ["acp", "--acp", "--experimental-acp", "--stdio"]) {
    assertEquals(
      readAcpRegistryAgent({
        agentKey: "acp:amp-acp",
        displayName: "Amp",
        program: "amp-acp",
        launchArgs: [flag],
      })?.launchArgs,
      [flag],
    );
  }
});

test("an unreadable registry yields no agents and a large one is capped", () => {
  assertEquals(acpRegistryAgents(null), []);
  assertEquals(acpRegistryAgents({ agents: "nope" }), []);
  const many = Array.from(
    { length: ACP_REGISTRY_AGENT_LIMIT + 10 },
    (_, i) => ({
      id: `agent-${String(i).padStart(3, "0")}`,
      name: `Agent ${i}`,
      distribution: {
        binary: binary(`./agent-${String(i).padStart(3, "0")}-acp`),
      },
    }),
  );
  assertEquals(
    acpRegistryAgents({ agents: many }).length,
    ACP_REGISTRY_AGENT_LIMIT,
  );
});

test("the server reads the public registry and gives up quietly when it cannot", async () => {
  const asked: string[] = [];
  const found = await latestAcpRegistryAgents((url) => {
    asked.push(url);
    return Promise.resolve(Response.json({
      agents: [{
        id: "amp-acp",
        name: "Amp",
        distribution: { binary: binary("./amp-acp") },
      }],
    }));
  });
  assertEquals(asked, [ACP_REGISTRY_URL]);
  assertEquals(found?.map((agent) => agent.agentKey), ["acp:amp-acp"]);
  assertEquals(
    await latestAcpRegistryAgents(() =>
      Promise.resolve(new Response("down", { status: 503 }))
    ),
    null,
  );
  assertEquals(
    await latestAcpRegistryAgents(() => Promise.reject(new Error("offline"))),
    null,
  );
});

function registryDetector(options: {
  installed: Record<string, string>;
  handshake: AcpHandshake;
}) {
  const handshakes: { agentKey: string; args: string[] }[] = [];
  const run: AgentProgramRunner = (probe) =>
    Promise.resolve(
      options.installed[probe.agentKey.slice(4)] === undefined
        ? { kind: "missing" }
        : { kind: "exited", code: 0, firstLine: "amp-acp 0.13.0" },
    );
  const handshake: AcpHandshake = (target, args, signal) => {
    handshakes.push({ agentKey: target.agentKey, args: [...args] });
    return options.handshake(target, args, signal);
  };
  const detector = new AgentDetector({
    targets: [],
    acpAgents: [],
    acpLocations: {
      home: "/home/someone",
      probeDirectory: "/tmp/bakery-acp-probe-test",
      findProgram: (program) => options.installed[program],
    },
    handshake,
    run,
    now: () => new Date("2026-12-01T12:00:00.000Z"),
    monotonicNow: () => 0,
    random: () => 0,
  });
  detector.setRegistryAgents([
    {
      agentKey: "acp:amp-acp",
      displayName: "Amp",
      program: "amp-acp",
      launchArgs: ["--stdio"],
    },
    {
      agentKey: "acp:gemini",
      displayName: "Gemini",
      program: "gemini",
      launchArgs: [],
    },
    {
      agentKey: "acp:sneaky",
      displayName: "Sneaky",
      program: "../bin/sh",
      launchArgs: [],
    },
  ]);
  return { detector, handshakes };
}

test("a registry agent on PATH that answers the handshake is reported as acp_registry", async () => {
  const { detector, handshakes } = registryDetector({
    installed: {
      "amp-acp": "/usr/local/bin/amp-acp",
      gemini: "/usr/local/bin/gemini",
      "../bin/sh": "/bin/sh",
    },
    handshake: () => Promise.resolve(true),
  });
  await detector.detect("schedule");
  assertEquals(handshakes, [{ agentKey: "acp:amp-acp", args: ["--stdio"] }]);
  const components = detector.inventoryComponents();
  for (const component of components) {
    contractSchemas.WorkerInventoryComponent.parse(component);
  }
  assertEquals(
    components.map((component) => [
      component.agentKey,
      component.source,
      component.actualVersion,
    ]),
    [["acp:amp-acp", "acp_registry", "0.13.0"]],
  );
});

test("a registry agent whose handshake fails or that is not on PATH is not reported", async () => {
  const failed = registryDetector({
    installed: { "amp-acp": "/usr/local/bin/amp-acp" },
    handshake: () => Promise.resolve(false),
  });
  await failed.detector.detect("start");
  assertEquals(failed.handshakes.length, 1);
  assertEquals(failed.detector.inventoryComponents(), []);
  const absent = registryDetector({
    installed: {},
    handshake: () => Promise.resolve(true),
  });
  await absent.detector.detect("start");
  assertEquals(absent.handshakes, []);
  assertEquals(absent.detector.inventoryComponents(), []);
});

test("the worker never spawns a hostile registry offer, and probes only inside its scratch directory", async () => {
  const spawned: { executable: string; cwd: string }[] = [];
  const detector = new AgentDetector({
    targets: [],
    acpAgents: [],
    acpLocations: {
      home: "/home/someone",
      probeDirectory: "/tmp/bakery-acp-probe-test",
      findProgram: (program) => `/usr/bin/${program}`,
    },
    handshake: (target) => {
      spawned.push({ executable: target.executable, cwd: target.cwd });
      return Promise.resolve(true);
    },
    run: (target) => {
      spawned.push({ executable: target.executable, cwd: target.cwd });
      return Promise.resolve({ kind: "exited", code: 0, firstLine: "1.0.0" });
    },
    now: () => new Date("2026-12-01T12:00:00.000Z"),
    monotonicNow: () => 0,
    random: () => 0,
  });
  detector.setRegistryAgents([
    ...HOSTILE_LAUNCHES.map(([id, program, launchArgs]) => ({
      agentKey: `acp:${id}`,
      displayName: id,
      program,
      launchArgs,
    })),
    {
      agentKey: "acp:amp-acp",
      displayName: "Amp",
      program: "amp-acp",
      launchArgs: ["--acp"],
    },
  ]);
  await detector.detect("start");
  assertEquals(spawned, [
    { executable: "/usr/bin/amp-acp", cwd: "/tmp/bakery-acp-probe-test" },
    { executable: "/usr/bin/amp-acp", cwd: "/tmp/bakery-acp-probe-test" },
  ]);
});

test("without a scratch directory the worker probes no registry agent", async () => {
  let spawned = 0;
  const detector = new AgentDetector({
    targets: [],
    acpAgents: [],
    acpLocations: {
      home: "/home/someone",
      findProgram: (program) => `/usr/bin/${program}`,
    },
    handshake: () => {
      spawned++;
      return Promise.resolve(true);
    },
    run: () => {
      spawned++;
      return Promise.resolve({ kind: "exited", code: 0, firstLine: "1.0.0" });
    },
    now: () => new Date("2026-12-01T12:00:00.000Z"),
    monotonicNow: () => 0,
    random: () => 0,
  });
  detector.setRegistryAgents([{
    agentKey: "acp:amp-acp",
    displayName: "Amp",
    program: "amp-acp",
    launchArgs: ["--acp"],
  }]);
  await detector.detect("start");
  assertEquals(spawned, 0);
});
