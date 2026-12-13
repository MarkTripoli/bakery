import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertFalse,
  assertThrows,
} from "../helpers/assert.ts";
import { join } from "node:path";
import {
  ACP_KNOWN_AGENTS,
  type AcpKnownAgent,
  AgentKeySchema,
  agentVersionSupport,
  isAgentKey,
  supportedAgentRange,
} from "@bakery/contracts/coding-agents";
import {
  AgentVersionCreateConfigSchema,
  contractSchemas,
} from "../../packages/contracts/src/contracts.ts";
import { AgentPackageDataSchema } from "../../packages/contracts/src/library-packages.ts";
import { agentDetectionColumns } from "../../packages/persistence/src/machine-readiness.ts";
import {
  AgentDetector,
  type AgentProbeTarget,
  type AgentProgramResult,
  type AgentProgramRunner,
} from "../../apps/worker/src/agent-detection.ts";
import {
  ACP_CLIENT_VERSION,
  type AcpHandshake,
  acpInitializeAccepted,
  acpInitializeRequest,
  runAcpHandshake,
} from "../../apps/worker/src/acp-handshake.ts";
import { writeFile, chmod, rm, readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import process from "node:process";

const SLUG_64 = "a".repeat(64);

test("an agent key is a built-in name or acp: and a lowercase slug of at most 64", () => {
  for (
    const valid of [
      "pi",
      "claude_code",
      "codex",
      "mastra",
      "acp:gemini",
      "acp:my-agent-2",
      `acp:${SLUG_64}`,
    ]
  ) {
    assert(AgentKeySchema.safeParse(valid).success, valid);
    assert(isAgentKey(valid), valid);
  }
  for (
    const invalid of [
      "",
      "gemini",
      "acp:",
      "acp:Gemini",
      "acp:gem_ini",
      "acp:gem ini",
      "acp:gemini;rm",
      "ACP:gemini",
      `acp:${SLUG_64}a`,
      "acp:gemini\n",
    ]
  ) {
    assertFalse(AgentKeySchema.safeParse(invalid).success, invalid);
    assertFalse(isAgentKey(invalid), invalid);
  }
});

test("agent configs and packages keep built-in harnesses and refuse acp: keys until ACP agents can run jobs", () => {
  for (const harness of ["pi", "claude_code", "codex", "mastra"]) {
    assertEquals(
      AgentVersionCreateConfigSchema.parse({ harness }).harness,
      harness,
    );
    assertEquals(
      AgentPackageDataSchema.parse({
        slug: "helper",
        name: "Helper",
        description: "",
        harness,
      }).harness,
      harness,
    );
  }
  for (const harness of ["acp:gemini", "acp:nothing-here", "acp:Bad"]) {
    const config = AgentVersionCreateConfigSchema.safeParse({ harness });
    const packaged = AgentPackageDataSchema.safeParse({
      slug: "helper",
      name: "Helper",
      description: "",
      harness,
    });
    assertFalse(config.success, harness);
    assertFalse(packaged.success, harness);
    if (harness !== "acp:Bad") {
      assert(
        JSON.stringify(config.error.issues).includes("can't run jobs yet"),
        harness,
      );
    }
  }
});

test("each known ACP agent has a fixed argv, a version probe and a supported range", () => {
  assertEquals(
    ACP_KNOWN_AGENTS.map((agent) => [
      agent.agentKey,
      agent.program,
      [...agent.launchArgs],
    ]),
    [
      ["acp:gemini", "gemini", ["--experimental-acp"]],
      ["acp:goose", "goose", ["acp"]],
      ["acp:opencode", "opencode", ["acp"]],
    ],
  );
  for (const agent of ACP_KNOWN_AGENTS) {
    assert(AgentKeySchema.safeParse(agent.agentKey).success);
    assertEquals([...agent.versionArgs], ["--version"]);
    assertEquals(
      supportedAgentRange(agent.agentKey),
      `>=${agent.minimumVersion}`,
    );
    assertEquals(
      agentVersionSupport(agent.agentKey, agent.minimumVersion),
      "supported",
    );
    assertEquals(agentVersionSupport(agent.agentKey, "0.0.1"), "unsupported");
    for (const arg of agent.launchArgs) {
      assertFalse(/[;&|$`<>\s]/.test(arg), arg);
    }
  }
  assertEquals(supportedAgentRange("acp:not-listed"), null);
});

test("an ACP agent from the registry is supported at any readable release version", () => {
  assertEquals(agentVersionSupport("acp:not-listed", "9.9.9"), "supported");
  assertEquals(agentVersionSupport("acp:not-listed", "0.1.0"), "supported");
  assertEquals(
    agentVersionSupport("acp:not-listed", "1.0.0-beta.1"),
    "unsupported",
  );
  assertEquals(
    agentVersionSupport("acp:not-listed", "not a version"),
    "unsupported",
  );
});

function acpComponent(overrides: Record<string, unknown> = {}) {
  return {
    componentKey: "harness.acp:gemini",
    kind: "harness",
    actualVersion: "0.62.0",
    installOwner: "external",
    adapterVersion: "agent-detection-1",
    observedAt: "2026-11-28T12:00:00.000Z",
    capabilities: [],
    maintenanceSupport: { remoteLogin: "none", verbs: [] },
    agentKey: "acp:gemini",
    signIn: "unknown",
    detectionTrigger: "schedule",
    source: "acp_known",
    featureSteering: null,
    featureToolGateway: null,
    featureUsage: null,
    ...overrides,
  };
}

test("the inventory contract accepts an acp: agent entry and refuses a malformed key", () => {
  assert(
    contractSchemas.WorkerInventoryComponent.safeParse(acpComponent()).success,
  );
  assertFalse(
    contractSchemas.WorkerInventoryComponent.safeParse(
      acpComponent({ agentKey: "acp:Gemini" }),
    ).success,
  );
  assertFalse(
    contractSchemas.WorkerInventoryComponent.safeParse(
      acpComponent({ agentKey: "mastra" }),
    ).success,
  );
});

test("the inventory stores an acp_known agent with its source, catalog features and supported range", () => {
  assertEquals(
    agentDetectionColumns(
      acpComponent({ featureUsage: true, featureToolGateway: false }),
    ),
    {
      agentKey: "acp:gemini",
      signIn: "unknown",
      support: "supported",
      supportedRange: ">=0.2.0",
      detectionTrigger: "schedule",
      source: "acp_known",
      featureSteering: null,
      featureToolGateway: null,
      featureUsage: null,
    },
  );
  assertEquals(
    agentDetectionColumns({
      ...acpComponent({ componentKey: "harness.pi", agentKey: "pi" }),
      source: undefined,
    }).source,
    "builtin",
  );
  for (
    const refused of [
      acpComponent({ componentKey: "harness.gemini" }),
      acpComponent({ source: undefined }),
      acpComponent({ source: "builtin" }),
      acpComponent({
        agentKey: "acp:not-listed",
        componentKey: "harness.acp:not-listed",
      }),
      acpComponent({ componentKey: "harness.pi", agentKey: "pi" }),
      acpComponent({ agentKey: null, signIn: null, detectionTrigger: null }),
    ]
  ) {
    assertThrows(() => agentDetectionColumns(refused));
  }
});

const GEMINI = ACP_KNOWN_AGENTS[0]!;

function acpDetector(options: {
  installed: Record<string, string>;
  answers: Record<string, AgentProgramResult>;
  handshake: AcpHandshake;
  agents?: readonly AcpKnownAgent[];
}) {
  const handshakes: { agentKey: string; args: string[] }[] = [];
  const runs: string[] = [];
  const run: AgentProgramRunner = (probe, args) => {
    runs.push(`${probe.agentKey}:${args.join(",")}`);
    return Promise.resolve(
      options.answers[probe.executable] ?? { kind: "missing" },
    );
  };
  const handshake: AcpHandshake = (target, args, signal) => {
    handshakes.push({ agentKey: target.agentKey, args: [...args] });
    return options.handshake(target, args, signal);
  };
  return {
    handshakes,
    runs,
    detector: new AgentDetector({
      targets: [],
      acpAgents: options.agents ?? [GEMINI],
      acpLocations: {
        home: "/home/someone",
        findProgram: (program) => options.installed[program],
      },
      handshake,
      run,
      now: () => new Date("2026-11-28T12:00:00.000Z"),
      monotonicNow: () => 0,
      random: () => 0,
    }),
  };
}

test("a known ACP agent found on PATH whose handshake succeeds is reported as acp_known", async () => {
  const { detector, handshakes } = acpDetector({
    installed: { gemini: "/usr/local/bin/gemini" },
    answers: {
      "/usr/local/bin/gemini": { kind: "exited", code: 0, firstLine: "0.62.0" },
    },
    handshake: () => Promise.resolve(true),
  });
  await detector.detect("schedule");
  const components = detector.inventoryComponents();
  assertEquals(handshakes, [{
    agentKey: "acp:gemini",
    args: ["--experimental-acp"],
  }]);
  assertEquals(components.length, 1);
  const [gemini] = components;
  contractSchemas.WorkerInventoryComponent.parse(gemini);
  assertEquals(
    [
      gemini!.componentKey,
      gemini!.agentKey,
      gemini!.actualVersion,
      gemini!.signIn,
      gemini!.detectionTrigger,
      gemini!.source,
      gemini!.featureSteering,
      gemini!.featureToolGateway,
      gemini!.featureUsage,
    ],
    [
      "harness.acp:gemini",
      "acp:gemini",
      "0.62.0",
      "unknown",
      "schedule",
      "acp_known",
      null,
      null,
      null,
    ],
  );
  assertEquals(agentDetectionColumns(gemini!).support, "supported");
});

test("a known ACP agent whose handshake fails is not reported", async () => {
  for (
    const handshake of [
      () => Promise.resolve(false),
      () => Promise.reject(new Error("spawn failed")),
    ]
  ) {
    const { detector, handshakes } = acpDetector({
      installed: { gemini: "/usr/local/bin/gemini" },
      answers: {
        "/usr/local/bin/gemini": {
          kind: "exited",
          code: 0,
          firstLine: "0.62.0",
        },
      },
      handshake,
    });
    await detector.detect("start");
    assertEquals(handshakes.length, 1);
    assertEquals(detector.inventoryComponents(), []);
  }
});

test("a known ACP agent not on PATH is not probed and not reported", async () => {
  const { detector, handshakes, runs } = acpDetector({
    installed: {},
    answers: {},
    handshake: () => Promise.resolve(true),
  });
  await detector.detect("refresh");
  assertEquals(runs, []);
  assertEquals(handshakes, []);
  assertEquals(detector.inventoryComponents(), []);
});

test("an ACP agent installed after start appears on the next run", async () => {
  const installed: Record<string, string> = {};
  const { detector } = acpDetector({
    installed,
    answers: {
      "/opt/bin/gemini": { kind: "exited", code: 0, firstLine: "0.62.0" },
    },
    handshake: () => Promise.resolve(true),
  });
  await detector.detect("start");
  assertEquals(detector.inventoryComponents(), []);
  installed.gemini = "/opt/bin/gemini";
  await detector.detect("refresh");
  assertEquals(
    detector.inventoryComponents().map((component) => component.agentKey),
    ["acp:gemini"],
  );
});

test("only an initialize response with protocol version 1 counts as a handshake", () => {
  assertEquals(
    acpInitializeAccepted(
      '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{}}}',
    ),
    true,
  );
  assertEquals(
    acpInitializeAccepted(
      '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":2}}',
    ),
    false,
  );
  assertEquals(
    acpInitializeAccepted(
      '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"no"}}',
    ),
    false,
  );
  assertEquals(acpInitializeAccepted('{"jsonrpc":"2.0","method":"log"}'), null);
  assertEquals(acpInitializeAccepted("starting up"), null);
});

test("the initialize request carries every field ACP requires, clientInfo.version included", () => {
  const request = JSON.parse(acpInitializeRequest());
  assertEquals(request.jsonrpc, "2.0");
  assertEquals(request.method, "initialize");
  assertEquals(request.params.protocolVersion, 1);
  assertEquals(typeof request.params.clientCapabilities, "object");
  assertEquals(typeof request.params.clientInfo.name, "string");
  assertEquals(typeof request.params.clientInfo.version, "string");
  assert(request.params.clientInfo.version.length > 0);
  assertEquals(request.params.clientInfo.version, ACP_CLIENT_VERSION);
});

async function fakeAgent(dir: string, name: string, body: string) {
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

function fakeTarget(executable: string, home: string): AgentProbeTarget {
  return {
    agentKey: "acp:gemini",
    executable,
    cwd: home,
    environment: { HOME: home },
  };
}

test("the real handshake speaks initialize over stdio to a fake agent process", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tmp-"));
  try {
    const answers = await fakeAgent(
      dir,
      "answers",
      [
        "read -r request",
        'case "$request" in *\'"method":"initialize"\'*) ;; *) exit 3 ;; esac',
        "echo 'not json yet'",
        'printf \'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\\n\'',
        "sleep 30",
      ].join("\n"),
    );
    const refuses = await fakeAgent(
      dir,
      "refuses",
      [
        "read -r request",
        'printf \'{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"no"}}\\n\'',
      ].join("\n"),
    );
    const signal = new AbortController().signal;
    const strict = await fakeAgent(
      dir,
      "strict",
      [
        "read -r request",
        'case "$request" in *\'"clientInfo":{\'*\'"version":"\'*) ;; *) printf \'{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"clientInfo.version expected string"}}\\n\'; exit 0 ;; esac',
        'printf \'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\\n\'',
      ].join("\n"),
    );
    const chatty = await fakeAgent(
      dir,
      "chatty",
      [
        "set -e",
        "trap '' PIPE",
        "echo starting >&2 || exit 9",
        "sleep 0.2",
        "read -r request",
        "echo got request >&2 || exit 9",
        "sleep 0.2",
        'printf \'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\\n\'',
      ].join("\n"),
    );
    const exits = await fakeAgent(dir, "exits", "exit 0");
    assert(await runAcpHandshake(fakeTarget(strict, dir), [], signal));
    assert(await runAcpHandshake(fakeTarget(chatty, dir), [], signal));
    const silent = await fakeAgent(dir, "silent", "sleep 30");
    assert(await runAcpHandshake(fakeTarget(answers, dir), [], signal));
    assertFalse(await runAcpHandshake(fakeTarget(refuses, dir), [], signal));
    assertFalse(await runAcpHandshake(fakeTarget(exits, dir), [], signal));
    assertFalse(
      await runAcpHandshake(fakeTarget(silent, dir), [], signal, 200),
    );
    assertFalse(
      await runAcpHandshake(fakeTarget(join(dir, "missing"), dir), [], signal),
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("a handshake ends when the agent answers even if a detached child keeps stderr open", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tmp-"));
  const pidFile = join(dir, "detached.pid");
  try {
    const daemon = await fakeAgent(
      dir,
      "daemon",
      [
        "read -r request",
        "setsid sleep 20 &",
        `echo $! > ${pidFile}`,
        "sleep 0.3",
        'printf \'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\\n\'',
        "sleep 30",
      ].join("\n"),
    );
    const started = performance.now();
    assert(
      await runAcpHandshake(
        fakeTarget(daemon, dir),
        [],
        new AbortController().signal,
      ),
    );
    assert(performance.now() - started < 10_000);
  } finally {
    const pid = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (pid > 0) {
      await Promise.resolve()
        .then(() => process.kill(pid, "SIGKILL"))
        .catch(() => undefined);
    }
    await rm(dir, { recursive: true });
  }
});
