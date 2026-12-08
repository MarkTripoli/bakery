import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { FIXED_CODING_PRESET } from "../../packages/contracts/src/workflow-presets.ts";
import { WORKFLOW_COMPILER_VERSION } from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { strictYaml } from "../fixtures/workflow-compiler/specimen.ts";
import {
  compilerPinOf,
  jsonPointerToSegments,
  validateWorkflowBindings,
  validateWorkflowDefinitionStatic,
} from "../../apps/server/src/modules/workflows/validation.ts";
import { AgentVersionCreateConfigSchema } from "../../packages/contracts/src/contracts.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import { extractFixedWorkflowSteps } from "../../apps/server/src/modules/work/run-steps.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";

const agentId = "00000000-0000-4000-8000-0000000000a1";

const minimal = {
  kind: "fixed",
  workflow: { kind: "fixed" },
  steps: [
    { id: "brief", uses: "task.brief", with: { brief: "$input.brief" } },
    {
      id: "implement",
      uses: "harness.implement",
      with: { planArtifact: "$step.brief.artifact.versionId" },
    },
  ],
};

function withSteps(steps: unknown, extra: Record<string, unknown> = {}) {
  return { kind: "fixed", steps, ...extra };
}

test("a valid step agentVersionId selector is accepted", async () => {
  const report = await validateWorkflowDefinitionStatic(
    withSteps([{ id: "ab", uses: "workflow.noop", agentVersionId: agentId }]),
  );
  assert(report.valid);
  assertEquals(report.errors, []);
});

test("valid minimal spec carries digest, graph and registry identity", async () => {
  const report = await validateWorkflowDefinitionStatic(minimal);
  assert(report.valid);
  assertEquals(report.errors, []);
  assertEquals(
    report.normalizedDigest,
    await sha256Hex(canonicalJson(minimal)),
  );
  assertEquals(report.registryVersion, 1);
  assertEquals(report.requiresRepository, true);
  assertEquals(report.graph, {
    kind: "fixed",
    steps: [
      { id: "brief", uses: "task.brief", requires: [] },
      { id: "implement", uses: "harness.implement", requires: [] },
    ],
  });
  assert(/^[0-9a-f]{64}$/.test(report.registryDigest ?? ""));
  assert(contractSchemas.ValidationReport.safeParse(report).success);
});

test("invalid spec omits all enrichment", async () => {
  const report = await validateWorkflowDefinitionStatic({ kind: "fixed" });
  assertFalse(report.valid);
  assertEquals(report.normalizedDigest, null);
  for (
    const key of [
      "graph",
      "requiresRepository",
      "registryVersion",
      "registryDigest",
    ]
  ) {
    assertFalse(key in report);
  }
  assert(contractSchemas.ValidationReport.safeParse(report).success);
});

const longSteps = Array.from({ length: 101 }, (_, i) => ({
  id: `step_${i}`,
  uses: "workflow.noop",
}));

const OVERRIDE_KEYS = [
  "billing",
  "model",
  "provider",
  "harness",
  "credentials",
  "credential",
  "apiKey",
  "secret",
  "agentConfig",
  "config",
  "run",
  "script",
  "command",
  "code",
  "env",
  "exec",
  "token",
  "password",
];

const cases: [string, unknown, string, string][] = [
  ["not object", [], "", "definition_not_object"],
  [
    "too large",
    withSteps([{
      id: "ab",
      uses: "workflow.noop",
      with: { x: "x".repeat(100_001) },
    }]),
    "",
    "definition_too_large",
  ],
  [
    "kind other",
    { kind: "graph", steps: [{ id: "ab", uses: "workflow.noop" }] },
    "/kind",
    "workflow_kind_unsupported",
  ],
  [
    "kind missing",
    { steps: [{ id: "ab", uses: "workflow.noop" }] },
    "/kind",
    "workflow_kind_unsupported",
  ],
  ["steps missing", { kind: "fixed" }, "/steps", "steps_required"],
  ["steps empty", withSteps([]), "/steps", "steps_required"],
  ["steps too many", withSteps(longSteps), "/steps", "steps_too_many"],
  ["step not object", withSteps(["x"]), "/steps/0", "step_not_object"],
  [
    "step id invalid",
    withSteps([{ id: "A", uses: "workflow.noop" }]),
    "/steps/0/id",
    "step_id_invalid",
  ],
  [
    "step id duplicate",
    withSteps([{ id: "ab", uses: "workflow.noop" }, {
      id: "ab",
      uses: "workflow.noop",
    }]),
    "/steps/1/id",
    "step_id_duplicate",
  ],
  [
    "action invalid",
    withSteps([{ id: "ab", uses: "Bad" }]),
    "/steps/0/uses",
    "step_action_invalid",
  ],
  [
    "action unknown",
    withSteps([{ id: "ab", uses: "no.such" }]),
    "/steps/0/uses",
    "action_unknown",
  ],
  ...["not-a-uuid", null, {}].map((agentVersionId) =>
    [
      `agent version invalid (${JSON.stringify(agentVersionId)})`,
      withSteps([{ id: "ab", uses: "workflow.noop", agentVersionId }]),
      "/steps/0/agentVersionId",
      "step_agent_version_invalid",
    ] as [string, unknown, string, string]
  ),
  [
    "requires invalid",
    withSteps([{ id: "ab", uses: "workflow.noop", requires: "git" }]),
    "/steps/0/requires",
    "step_requires_invalid",
  ],
  [
    "agents not object",
    withSteps([{ id: "ab", uses: "workflow.noop" }], { agents: [] }),
    "/agents",
    "agents_not_object",
  ],
  [
    "binding action unknown",
    withSteps([{ id: "ab", uses: "workflow.noop" }], {
      agents: { "no.such": agentId },
    }),
    "/agents",
    "agent_binding_action_unknown",
  ],
  [
    "binding id invalid",
    withSteps([{ id: "ab", uses: "workflow.noop" }], {
      agents: { "harness.implement": "nope" },
    }),
    "/agents/harness.implement",
    "agent_binding_id_invalid",
  ],
  ...OVERRIDE_KEYS.flatMap((key) => [
    [
      `override key ${key} on step`,
      withSteps([{ id: "ab", uses: "workflow.noop", [key]: "secret-value" }]),
      `/steps/0/${key}`,
      "step_binding_override_forbidden",
    ] as [string, unknown, string, string],
    [
      `override key ${key} at root`,
      withSteps([{ id: "ab", uses: "workflow.noop" }], {
        [key]: "secret-value",
      }),
      `/${key}`,
      "step_binding_override_forbidden",
    ] as [string, unknown, string, string],
  ]),
  [
    "structure invalid",
    withSteps([{ id: "ab", uses: "workflow.noop", repeat: "x" }]),
    "",
    "workflow_structure_invalid",
  ],
];

for (const [name, definition, path, code] of cases) {
  test(`error ${code}: ${name}`, async () => {
    const report = await validateWorkflowDefinitionStatic(definition);
    assertFalse(report.valid);
    assert(
      report.errors.some((e) => e.path === path && e.code === code),
      JSON.stringify(report.errors),
    );
  });
}

test("non-array requires on executable action yields exactly one issue", async () => {
  const report = await validateWorkflowDefinitionStatic(
    withSteps([{ id: "impl", uses: "harness.implement", requires: "git" }]),
  );
  assertFalse(report.valid);
  assertEquals(
    report.errors.filter((e) => e.path === "/steps/0/requires").length,
    1,
    JSON.stringify(report.errors),
  );
});

test("workflow.noop is executable, so it draws no action_not_executable warning", async () => {
  const report = await validateWorkflowDefinitionStatic(
    withSteps([{ id: "ab", uses: "workflow.noop" }]),
  );
  assert(report.valid);
  // This test used to expect `action_not_executable` here. The admission fix
  // made `workflow.noop` runtime-implemented, and `isExecutableAction` asks
  // admission, so the warning that said "nothing can run this" is now wrong.
  assertEquals(report.warnings.map((w) => [w.path, w.code]), []);
});

test("model action without a binding warns model_agent_unbound", async () => {
  const report = await validateWorkflowDefinitionStatic(
    withSteps([{ id: "plan", uses: "rpi.plan" }]),
  );
  assert(report.warnings.some((w) => w.code === "model_agent_unbound"));
});

test("report never echoes submitted values", async () => {
  const sentinel = "SENTINEL-VALUE-xyz";
  const report = await validateWorkflowDefinitionStatic({
    kind: sentinel,
    steps: [{
      id: sentinel,
      uses: sentinel,
      requires: sentinel,
      [sentinel]: 1,
    }],
    agents: { [sentinel]: sentinel },
  });
  assertFalse(JSON.stringify(report).includes(sentinel));
  const bad = await validateWorkflowDefinitionStatic(sentinel);
  assertFalse(JSON.stringify(bad).includes(sentinel));
});

test("parity: statically valid fixtures pass the admission extractor", async () => {
  // The preset is a compiled plan, so it is deliberately not one of these:
  // the extractor refuses plans, which its own case asserts.
  const fixtures = [
    minimal,
    {
      kind: "workflow",
      workflow: { kind: "fixed" },
      steps: [{ id: "ab", uses: "workflow.noop" }],
    },
    withSteps([{ id: "ab", uses: "quality.check", requires: ["git"] }]),
  ];
  for (const fixture of fixtures) {
    const report = await validateWorkflowDefinitionStatic(fixture);
    assert(report.valid, JSON.stringify(report.errors));
    extractFixedWorkflowSteps(fixture);
  }
  assertEquals(
    (await validateWorkflowDefinitionStatic(FIXED_CODING_PRESET.spec))
      .normalizedDigest,
    FIXED_CODING_PRESET.digest,
  );
});

test("jsonPointerToSegments converts pointers to segment arrays", () => {
  assertEquals(jsonPointerToSegments(""), []);
  assertEquals(jsonPointerToSegments("/steps/3/uses"), ["steps", 3, "uses"]);
  assertEquals(jsonPointerToSegments("/agents/a~1b~0c"), ["agents", "a/b~c"]);
});

test("requires values admission rejects are step_requires_invalid", async () => {
  for (const requires of [["bogus"], ["git", "git"]]) {
    const report = await validateWorkflowDefinitionStatic(
      withSteps([{ id: "impl", uses: "harness.implement", requires }]),
    );
    assertFalse(report.valid);
    assert(
      report.errors.some((e) =>
        e.path === "/steps/0/requires" && e.code === "step_requires_invalid"
      ),
    );
  }
});

async function bindingTransaction(
  allowedCapabilities: readonly string[],
  options: { billing?: boolean } = {},
): Promise<PgTransactionClient> {
  const config = AgentVersionCreateConfigSchema.parse({
    harness: "codex",
    allowedCapabilities,
    ...(options.billing === false ? {} : {
      billing: {
        provider: "preset-provider",
        billingAccountId: "preset-account",
        model: "preset-model",
        billingRoute: "api",
        maxTokens: 1_000,
        maxUsdReservation: 1,
        pricingMetadataSnapshot: "preset-price",
      },
    }),
  });
  const row = {
    id: agentId,
    revision: 1,
    config,
    digest: await sha256Hex(canonicalJson(config)),
    agent_enabled: true,
  };
  return {
    query: (sql: string) =>
      Promise.resolve({
        rows: sql.includes("organization_spend_settings")
          ? [{ enforceLimits: true }]
          : [row],
        rowCount: 1,
      }),
  } as unknown as PgTransactionClient;
}

test("binding policy denial is reported at the agent and at the failing step requires", async () => {
  const transaction = await bindingTransaction([
    "git",
    "shell",
    "web",
    "model",
  ]);
  const { errors: issues } = await validateWorkflowBindings(
    transaction,
    "00000000-0000-4000-8000-0000000000b1",
    {
      kind: "fixed",
      steps: [
        { id: "first", uses: "harness.implement" },
        { id: "second", uses: "harness.implement", requires: ["browser"] },
        { id: "third", uses: "harness.implement" },
      ],
      agents: { "harness.implement": agentId },
    },
  );
  assertEquals(
    issues.map(({ path, code }) => ({ path, code })),
    [
      {
        path: "/agents/harness.implement",
        code: "agent_action_capability_denied",
      },
      { path: "/steps/1/requires", code: "agent_action_capability_denied" },
    ],
  );
});

test("binding policy that admits every step reports nothing", async () => {
  const transaction = await bindingTransaction([
    "git",
    "shell",
    "web",
    "model",
    "browser",
  ]);
  const { errors: issues } = await validateWorkflowBindings(
    transaction,
    "00000000-0000-4000-8000-0000000000b1",
    {
      kind: "fixed",
      steps: [
        { id: "first", uses: "harness.implement" },
        { id: "second", uses: "harness.implement", requires: ["browser"] },
      ],
      agents: { "harness.implement": agentId },
    },
  );
  assertEquals(issues, []);
});

test("each failing step of one action reports its own policy code", async () => {
  // quality.check needs no model; the agent allows its registry set only and
  // has no billing. Step 0 adds a denied capability, step 1 adds model.
  const transaction = await bindingTransaction(["git", "shell", "browser"], {
    billing: false,
  });
  const { errors: issues } = await validateWorkflowBindings(
    transaction,
    "00000000-0000-4000-8000-0000000000b1",
    {
      kind: "fixed",
      steps: [
        { id: "first", uses: "quality.check", requires: ["web"] },
        { id: "second", uses: "quality.check", requires: ["model"] },
        { id: "third", uses: "quality.check" },
      ],
      agents: { "quality.check": agentId },
    },
  );
  assertEquals(
    issues.map(({ path, code }) => ({ path, code })),
    [
      { path: "/agents/quality.check", code: "agent_action_capability_denied" },
      { path: "/steps/0/requires", code: "agent_action_capability_denied" },
      { path: "/steps/1/requires", code: "model_billing_required" },
    ],
  );
});

const compilerDoc = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  name: "noop-flow",
  description: "Single no-op step.",
  steps: [{ id: "first", uses: "workflow.noop", with: {} }],
};

test("validate report carries compiler version and semantic digest for a compilable workflow", async () => {
  const report = await validateWorkflowDefinitionStatic(compilerDoc);
  assertEquals(report.compilerDiagnostics, []);
  assertEquals(report.compilerVersion, WORKFLOW_COMPILER_VERSION);
  assert(/^[0-9a-f]{64}$/.test(report.semanticDigest ?? ""));
});

test("validate report returns stable pointer diagnostics for an invalid workflow", async () => {
  const bad = {
    ...compilerDoc,
    steps: [
      { id: "first", uses: "workflow.noop", with: {} },
      { id: "first", uses: "workflow.noop", with: {} },
    ],
  };
  const report = await validateWorkflowDefinitionStatic(bad);
  assertEquals(report.semanticDigest, null);
  assertEquals(report.compilerDiagnostics.map((d) => [d.path, d.code]), [
    ["/steps/1/id", "node_id_duplicate"],
  ]);
  const again = await validateWorkflowDefinitionStatic(bad);
  assertEquals(again.compilerDiagnostics, report.compilerDiagnostics);
});

test("semantic digest ignores JSON vs YAML formatting and key order", async () => {
  const yamlText = [
    "name: noop-flow",
    "description: Single no-op step.",
    "kind: workflow",
    "apiVersion: bakery.dev/v1",
    "steps:",
    "  - {id: first, uses: workflow.noop, with: {}}",
    "",
  ].join("\n");
  const fromYaml = await validateWorkflowDefinitionStatic(
    strictYaml(yamlText),
  );
  const fromJson = await validateWorkflowDefinitionStatic(
    JSON.parse(JSON.stringify(compilerDoc, null, 4)),
  );
  assert(fromJson.semanticDigest !== null);
  assertEquals(fromYaml.semanticDigest, fromJson.semanticDigest);
});

test("an execution-affecting edit changes the semantic digest", async () => {
  const base = await validateWorkflowDefinitionStatic(compilerDoc);
  const edited = await validateWorkflowDefinitionStatic({
    ...compilerDoc,
    steps: [{ id: "second", uses: "workflow.noop", with: {} }],
  });
  assert(edited.semanticDigest !== null);
  assert(edited.semanticDigest !== base.semanticDigest);
});

test("a secret reference is rejected without echoing its value", async () => {
  const secret = "$secret.sk_live_TOPSECRETVALUE";
  const report = await validateWorkflowDefinitionStatic({
    ...compilerDoc,
    steps: [{ id: "first", uses: "workflow.noop", with: { token: secret } }],
  });
  assertEquals(report.semanticDigest, null);
  assert(report.compilerDiagnostics.length > 0);
  assertFalse(JSON.stringify(report).includes("TOPSECRETVALUE"));
});

// --- #16: the compiler is the structural authority for compiler-grammar documents.

const OPEN_ORG = "00000000-0000-4000-8000-0000000000b1";

const noopNode = (id: string) => ({ id, uses: "workflow.noop", with: {} });

const freeformNode = (id: string) => ({
  id,
  uses: "agent.freeform",
  with: {
    prompt: "Summarize the task.",
    maxTurns: 2,
    timeout: "5m",
    maxCostUsd: 1,
    allowedTools: [],
  },
});

/** A compiler-grammar document (`apiVersion` declared) around the given steps. */
function compilerGrammar(
  steps: unknown[],
  extra: Record<string, unknown> = {},
) {
  return {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "nested-flow",
    description: "Containers around no-op and model steps.",
    inputs: { target: { type: "string", required: true } },
    steps,
    ...extra,
  };
}

const NESTED_CONTAINERS: [string, unknown][] = [
  ["sequence", { id: "group", steps: [noopNode("one"), noopNode("two")] }],
  ["wait", { id: "pause", wait: { duration: "1m" } }],
  ["branch", {
    id: "choose",
    branch: {
      when: '$input.target == "prod"',
      then: [noopNode("on_prod")],
      else: [noopNode("on_dev")],
    },
  }],
  ["repeat", {
    id: "fix",
    repeat: {
      max: 2,
      seed: { currentCandidate: { done: false } },
      until: "$repeat.currentCandidate.done == true",
      steps: [noopNode("try_one")],
      outputs: { currentCandidate: { done: false } },
    },
  }],
  ["parallel", {
    id: "fan",
    parallel: {
      maxConcurrency: 2,
      join: "all-required",
      failurePolicy: "stop-dependent",
      branches: [
        { id: "lane_a", workspace: "main", steps: [noopNode("work_a")] },
        {
          id: "lane_b",
          workspace: "main",
          steps: [{
            ...noopNode("work_b"),
            files: { read: ["inputs"], write: ["outputs"] },
          }],
        },
      ],
    },
  }],
];

for (const [kind, node] of NESTED_CONTAINERS) {
  test(`a ${kind} node the compiler accepts is not rejected by the flat validator`, async () => {
    const definition = compilerGrammar([node]);
    const report = await validateWorkflowDefinitionStatic(definition);
    assertEquals(report.compilerDiagnostics, []);
    assertEquals(report.errors, []);
    assert(report.valid, `${kind} must validate`);
    assert(/^[0-9a-f]{64}$/.test(report.semanticDigest ?? ""));
    assertEquals(
      report.normalizedDigest,
      await sha256Hex(canonicalJson(definition)),
    );
    assertEquals(report.registryVersion, 1);
    assert(report.graph !== undefined);
    assertEquals(report.requiresRepository, kind === "parallel");
  });
}

test("lanes that name no workspace need no repository (#438)", async () => {
  const report = await validateWorkflowDefinitionStatic(compilerGrammar([{
    id: "fan",
    parallel: {
      maxConcurrency: 1,
      join: "all-required",
      failurePolicy: "stop-dependent",
      branches: [
        { id: "lane_a", steps: [noopNode("work_a")] },
        { id: "lane_b", steps: [noopNode("work_b")] },
      ],
    },
  }]));
  assertEquals(report.errors, []);
  assertEquals(report.requiresRepository, false);
});

test("a flat compiler-grammar list still validates unchanged", async () => {
  const report = await validateWorkflowDefinitionStatic(
    compilerGrammar([noopNode("one"), noopNode("two")]),
  );
  assert(report.valid);
  assertEquals(report.errors, []);
});

test("a definition the compiler rejects is invalid and its diagnostics are errors", async () => {
  const secret = "$secret.sk_live_TOPSECRETVALUE";
  const report = await validateWorkflowDefinitionStatic(
    compilerGrammar([{ ...noopNode("first"), with: { token: secret } }]),
  );
  assertFalse(report.valid);
  assertEquals(report.normalizedDigest, null);
  assertEquals(report.semanticDigest, null);
  assert(report.compilerDiagnostics.length > 0);
  for (const diagnostic of report.compilerDiagnostics) {
    assert(
      report.errors.some((e) =>
        e.path === diagnostic.path && e.code === diagnostic.code
      ),
      `${diagnostic.path}:${diagnostic.code} must be an error`,
    );
  }
  assertFalse(JSON.stringify(report).includes("TOPSECRETVALUE"));
});

test("a catalog diagnostic on an action's input blocks a compiler-grammar document", async () => {
  // delivery.merge needs repositoryId and candidate; an empty `with` is refused
  // by the action's input schema, and that verdict stands as an error.
  const report = await validateWorkflowDefinitionStatic(
    compilerGrammar([{
      id: "land",
      uses: "delivery.merge",
      with: {},
      effectKey: ["merge", "$input.target"],
    }]),
  );
  assertFalse(report.valid);
  for (const field of ["repositoryId", "candidate"]) {
    assert(
      report.errors.some((e) =>
        e.path === `/steps/0/with/${field}` && e.code === "input_field_missing"
      ),
      field,
    );
  }
  assertEquals(report.semanticDigest, null);
});

test("a nested step the compiler rejects blocks validation at its authored path", async () => {
  const report = await validateWorkflowDefinitionStatic(compilerGrammar([{
    id: "choose",
    branch: {
      when: '$input.target == "prod"',
      then: [noopNode("same"), noopNode("same")],
      else: [noopNode("on_dev")],
    },
  }]));
  assertFalse(report.valid);
  assert(report.errors.length > 0);
  assert(
    report.errors.every((e) => e.path.startsWith("/steps/0/branch/then/")),
    JSON.stringify(report.errors),
  );
});

test("a legacy document without apiVersion keeps the flat verdict", async () => {
  for (const spec of [FIXED_CODING_PRESET.spec, minimal]) {
    const report = await validateWorkflowDefinitionStatic(spec);
    assert(report.valid, JSON.stringify(report.errors));
    assertEquals(report.errors, []);
  }
});

test("nested steps warn at their own authored paths", async () => {
  const report = await validateWorkflowDefinitionStatic(compilerGrammar([{
    id: "choose",
    branch: {
      when: '$input.target == "prod"',
      then: [freeformNode("on_prod")],
      else: [noopNode("on_dev")],
    },
  }]));
  assert(report.valid, JSON.stringify(report.errors));
  // The model step has no bound agent; workflow.noop is runtime-implemented, so
  // it draws no `action_not_executable` warning (it used to, before admission
  // learned about the third execution table).
  assertEquals(
    report.warnings.map((w) => [w.path, w.code]),
    [
      ["/steps/0/branch/then/0/uses", "model_agent_unbound"],
    ],
  );
});

const NESTED_MODEL_FLOW = compilerGrammar([{
  id: "choose",
  branch: {
    when: '$input.target == "prod"',
    then: [freeformNode("on_prod")],
    else: [noopNode("on_dev")],
  },
}], { agents: { "agent.freeform": agentId } });

test("agent binding is validated for steps nested in containers", async () => {
  // The agent allows no model capability. A binding check that only reads the
  // top-level steps would skip this document and let it publish.
  const transaction = await bindingTransaction(["git"]);
  const { errors } = await validateWorkflowBindings(
    transaction,
    OPEN_ORG,
    NESTED_MODEL_FLOW,
  );
  assertEquals(
    errors.map(({ path, code }) => ({ path, code })),
    [
      {
        path: "/agents/agent.freeform",
        code: "agent_action_capability_denied",
      },
      {
        path: "/steps/0/branch/then/0/requires",
        code: "agent_action_capability_denied",
      },
    ],
  );
});

test("nested steps report their binding under the qualified step id", async () => {
  const transaction = await bindingTransaction(["model"]);
  const { errors, bindings } = await validateWorkflowBindings(
    transaction,
    OPEN_ORG,
    NESTED_MODEL_FLOW,
  );
  assertEquals(errors, []);
  assertEquals(
    bindings.map((b) => [b.stepId, b.action, b.source, b.agentVersionId]),
    [
      ["choose.on_prod", "agent.freeform", "workflow", agentId],
      ["choose.on_dev", "workflow.noop", "none", null],
    ],
  );
});

// --- #16 AC6: the pin a published version stores.

test("a compiled version is pinned with the compiler version and digest it returned", async () => {
  const report = await validateWorkflowDefinitionStatic(
    compilerGrammar([noopNode("first")]),
  );
  assert(report.valid);
  assertEquals(compilerPinOf(report), {
    compilerVersion: WORKFLOW_COMPILER_VERSION,
    semanticDigest: report.semanticDigest,
  });
});

test("a nested compiled version is pinned too", async () => {
  const report = await validateWorkflowDefinitionStatic(
    compilerGrammar([NESTED_CONTAINERS[2][1]]),
  );
  assert(report.valid);
  assert(/^[0-9a-f]{64}$/.test(compilerPinOf(report)?.semanticDigest ?? ""));
});

test("a version the compiler did not accept carries no pin, not half of one", async () => {
  // A legacy flat document: the compiler reports its version but no digest.
  const legacy = await validateWorkflowDefinitionStatic(minimal);
  assert(legacy.valid);
  assertEquals(legacy.compilerVersion, WORKFLOW_COMPILER_VERSION);
  assertEquals(legacy.semanticDigest, null);
  assertEquals(compilerPinOf(legacy), null);
});

test("a workflow seat is refused when its version is not on offer or would run the workflow itself", async () => {
  const child = "11111111-1111-4111-8111-111111111111";
  const childSpec = {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    steps: [{ id: "leaf", uses: "workflow.noop", with: {} }],
  };
  const team = {
    ...compilerDoc,
    steps: [{
      id: "team",
      route: {
        entry: "helper",
        maxHops: 2,
        exits: ["done"],
        seats: [{ id: "helper", call: { workflow: child }, handsTo: ["done"] }],
      },
    }],
  };
  const unpublished = await validateWorkflowDefinitionStatic(team);
  assertEquals(unpublished.compilerDiagnostics.map((d) => [d.path, d.code]), [
    ["/steps/0/route/seats/0/call/workflow", "call_version_unavailable"],
  ]);
  const calls = new Map([[child, childSpec]]);
  const offered = await validateWorkflowDefinitionStatic(team, calls);
  assertEquals(offered.compilerDiagnostics, []);
  assertEquals(offered.valid, true);
  const itself = await validateWorkflowDefinitionStatic(
    team,
    calls,
    new Set([child]),
  );
  assertFalse(itself.valid);
  assertEquals(itself.compilerDiagnostics, [{
    path: "/steps/0/route/seats/0/call/workflow",
    code: "route_seat_runs_itself",
    message: "This workflow would end up running itself. Choose another.",
  }]);
});
