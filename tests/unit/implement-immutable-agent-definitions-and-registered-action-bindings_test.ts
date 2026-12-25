import { test } from "node:test";
import {
  assert,
  assertEquals,
  assertFalse,
  assertThrows,
} from "../helpers/assert.ts";
import {
  AgentVersionCreateConfigSchema,
  contractSchemas,
} from "../../packages/contracts/src/contracts.ts";
import {
  WORKFLOW_ACTION_METADATA,
  WORKFLOW_ACTION_NAMES,
  WORKFLOW_ACTION_REGISTRY_VERSION,
} from "../../packages/contracts/src/workflow-action-registry.ts";
import type { PgTransactionClient } from "../../apps/server/src/platform/database.ts";
import {
  canonicalJson,
  sha256Hex,
} from "../../apps/server/src/platform/canonical-json.ts";
import {
  validateWorkflowBindings,
  validateWorkflowDefinitionStatic,
} from "../../apps/server/src/modules/workflows/validation.ts";
import {
  AGENT_VERSION_ID_PATTERN,
  isAgentVersionSelector,
  selectStepAgentVersion,
} from "../../packages/persistence/src/action-admission.ts";
import { createWorkflowActionRuntime } from "../../apps/server/src/modules/workflows/action-runtime.ts";
import { createWorkflowActionRoutes } from "../../apps/server/src/modules/workflow-actions/routes.ts";
import {
  assertDispatchableWorkflowActionsRegistered,
  ImplementedActionRegistryError,
  workflowRuntimeImplementedActions,
} from "../../packages/contracts/src/implemented-actions.ts";
import {
  workerActionCapabilities,
  workerActionOutputSchema,
} from "../../packages/contracts/src/contracts.ts";
import { WorkflowActionRegistry } from "../../packages/contracts/src/workflow-action-registry.ts";
import * as persistence from "../../packages/persistence/src/index.ts";
import { extractFixedWorkflowSteps } from "../../apps/server/src/modules/work/run-steps.ts";
import { actionAndInputFromSnapshot } from "../../packages/persistence/src/repository-admission.ts";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";

const stepAgent = "00000000-0000-4000-8000-000000000001";
const workflowAgent = "00000000-0000-4000-8000-000000000002";
const profileAgent = "00000000-0000-4000-8000-000000000003";
const digest = "a".repeat(64);
const action = "quality.check";

test("selectStepAgentVersion resolves all eight presence combinations", () => {
  for (const hasStep of [false, true]) {
    for (const hasWorkflow of [false, true]) {
      for (const hasProfile of [false, true]) {
        const result = selectStepAgentVersion({
          action,
          stepAgentVersionId: hasStep ? stepAgent : null,
          workflowAgents: hasWorkflow ? { [action]: workflowAgent } : undefined,
          profileAgentBindings: hasProfile
            ? { [action]: profileAgent }
            : undefined,
        });
        const expected = hasStep
          ? { source: "step", agentVersionId: stepAgent }
          : hasWorkflow
          ? { source: "workflow", agentVersionId: workflowAgent }
          : hasProfile
          ? { source: "profile", agentVersionId: profileAgent }
          : { source: "none", agentVersionId: null };
        assertEquals(result, expected);
      }
    }
  }
});

test("selectStepAgentVersion ignores bindings for other actions", () => {
  assertEquals(
    selectStepAgentVersion({
      action,
      stepAgentVersionId: undefined,
      workflowAgents: { "rpi.design": workflowAgent },
      profileAgentBindings: { "rpi.design": profileAgent },
    }),
    { source: "none", agentVersionId: null },
  );
});

test("isAgentVersionSelector accepts only well-formed uuid strings", () => {
  for (const value of [stepAgent, workflowAgent, stepAgent.toUpperCase()]) {
    assertEquals(isAgentVersionSelector(value), true);
  }
  for (
    const value of [
      null,
      undefined,
      {},
      [],
      7,
      "",
      "not-a-uuid",
      "00000000-0000-9000-8000-000000000001",
      "00000000-0000-4000-c000-000000000001",
      ` ${stepAgent}`,
    ]
  ) {
    assertEquals(isAgentVersionSelector(value), false);
  }
  assertEquals(AGENT_VERSION_ID_PATTERN.test(stepAgent), true);
});

test("the selector pattern has exactly one definition", async () => {
  assertEquals(persistence.AGENT_VERSION_ID_PATTERN, AGENT_VERSION_ID_PATTERN);
  for (
    const path of [
      "apps/server/src/modules/work/run-steps.ts",
      "apps/server/src/modules/workflows/validation.ts",
      "packages/persistence/src/repository-admission.ts",
    ]
  ) {
    const source = await readFile(
      new URL(`../../${path}`, import.meta.url),
      "utf8",
    );
    assertEquals(source.includes("AGENT_VERSION_ID_PATTERN ="), false, path);
  }
});

function workflowSpec(stepSelector?: unknown, withSelector = false) {
  return {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "selector table",
    agents: { [action]: workflowAgent },
    steps: [{
      id: "quality",
      uses: action,
      ...(withSelector ? { agentVersionId: stepSelector } : {}),
      with: { checks: ["fmt"] },
    }],
  };
}

test("run step extraction accepts valid and rejects malformed step selectors", () => {
  assertEquals(
    extractFixedWorkflowSteps(workflowSpec(stepAgent, true))[0]
      .stepAgentVersionId,
    stepAgent,
  );
  assertEquals(
    extractFixedWorkflowSteps(workflowSpec())[0].stepAgentVersionId,
    null,
  );
  for (const value of [null, undefined, {}, "not-a-uuid", 7]) {
    assertThrows(
      () => extractFixedWorkflowSteps(workflowSpec(value, true)),
      Error,
      "WORKFLOW_VERSION_INVALID",
    );
  }
});

function snapshot(frozenAgentId: string, stepSelector?: string) {
  return {
    schemaVersion: 1,
    executionMode: "repository",
    inputs: {},
    workflow: {
      id: "00000000-0000-4000-8000-000000000010",
      revision: 1,
      digest,
      normalizedSpec: workflowSpec(stepSelector, stepSelector !== undefined),
    },
    repositoryProfile: {
      config: {
        schemaVersion: 1,
        workflow: { kind: "fixed" },
        branches: { base: "main", allowedPatterns: ["feature/*"] },
        worktree: { root: ".bakery/worktrees" },
        agentBindings: { [action]: profileAgent },
      },
    },
    stepAgents: {
      quality: {
        agentVersionId: frozenAgentId,
        revision: 1,
        digest,
        config: { harness: "pi" },
        skillRefs: [],
      },
    },
  };
}

test("snapshot projection precedence is step, then workflow, then profile", () => {
  const project = (frozen: string, selector?: string) =>
    actionAndInputFromSnapshot({
      runSnapshot: snapshot(frozen, selector),
      stepKey: "quality",
      stepOutputs: {},
      repositoryId: null,
    }).agent?.agentVersionId;
  assertEquals(project(stepAgent, stepAgent), stepAgent);
  assertEquals(project(workflowAgent), workflowAgent);
  assertThrows(
    () => project(workflowAgent, stepAgent),
    Error,
    "FROZEN_STEP_AGENT_MISMATCH",
  );
});

// Part 2: validation and publication.

const orgId = "00000000-0000-4000-8000-0000000000b1";

async function stubTransaction(
  allowedCapabilities: readonly string[],
  options: { billing?: boolean; agentIds?: readonly string[] } = {},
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
  const rowDigest = await sha256Hex(canonicalJson(config));
  const ids = options.agentIds ?? [stepAgent, workflowAgent];
  const rows = ids.map((id, index) => ({
    id,
    revision: index + 1,
    config,
    digest: rowDigest,
    agent_enabled: true,
  }));
  return {
    query: (sql: string, params: unknown[]) => {
      if (sql.includes("organization_spend_settings")) {
        return Promise.resolve({
          rows: [{ enforceLimits: true }],
          rowCount: 1,
        });
      }
      const wanted = new Set(params[1] as string[]);
      const found = rows.filter((row) => wanted.has(row.id));
      return Promise.resolve({ rows: found, rowCount: found.length });
    },
  } as unknown as PgTransactionClient;
}

test("static validation: invalid step selector and override keys never echo values", async () => {
  const report = await validateWorkflowDefinitionStatic({
    kind: "fixed",
    model: "leaked-model-value",
    steps: [
      {
        id: "ab",
        uses: "workflow.noop",
        agentVersionId: "leaked-selector",
        billing: "leaked-billing-value",
      },
    ],
  });
  assertFalse(report.valid);
  assertEquals(
    report.errors.map(({ path, code }) => ({ path, code })),
    [
      { path: "/model", code: "step_binding_override_forbidden" },
      { path: "/steps/0/agentVersionId", code: "step_agent_version_invalid" },
      { path: "/steps/0/billing", code: "step_binding_override_forbidden" },
    ],
  );
  const serialized = JSON.stringify(report);
  for (
    const leaked of [
      "leaked-model-value",
      "leaked-selector",
      "leaked-billing-value",
    ]
  ) {
    assertFalse(serialized.includes(leaked));
  }
});

test("model_agent_unbound warns only when neither step nor workflow binds", async () => {
  const warningsFor = async (
    steps: unknown[],
    extra: Record<string, unknown> = {},
  ) =>
    (await validateWorkflowDefinitionStatic({ kind: "fixed", steps, ...extra }))
      .warnings.filter((w) => w.code === "model_agent_unbound")
      .map((w) => w.path);
  assertEquals(
    await warningsFor([{ id: "impl", uses: "harness.implement" }]),
    ["/steps/0/uses"],
  );
  assertEquals(
    await warningsFor([
      { id: "impl", uses: "harness.implement", agentVersionId: stepAgent },
    ]),
    [],
  );
  assertEquals(
    await warningsFor([{ id: "impl", uses: "harness.implement" }], {
      agents: { "harness.implement": workflowAgent },
    }),
    [],
  );
});

test("bindings report step, workflow and none sources with pointer attribution inputs", async () => {
  const transaction = await stubTransaction(
    ["git", "shell", "web", "model", "browser"],
  );
  const result = await validateWorkflowBindings(transaction, orgId, {
    kind: "fixed",
    steps: [
      { id: "brief", uses: "task.brief" },
      { id: "first", uses: "harness.implement", agentVersionId: stepAgent },
      { id: "second", uses: "harness.implement" },
    ],
    agents: { "harness.implement": workflowAgent },
  });
  assertEquals(result.errors, []);
  assertEquals(result.bindings.map((b) => [b.stepId, b.source]), [
    ["brief", "none"],
    ["first", "step"],
    ["second", "workflow"],
  ]);
  const [brief, first, second] = result.bindings;
  assertEquals(brief.agentVersionId, null);
  assertEquals(brief.revision, null);
  assertEquals(brief.digest, null);
  assertEquals(first.agentVersionId, stepAgent);
  assertEquals(first.revision, 1);
  assertEquals(second.agentVersionId, workflowAgent);
  assertEquals(second.revision, 2);
  assert(/^[0-9a-f]{64}$/.test(first.digest ?? ""));
  assert(first.modelBillingRequired);
  assert(first.requiredCapabilities.includes("model"));
  for (const binding of result.bindings) {
    assertEquals(Object.keys(binding).sort(), [
      "action",
      "agentVersionId",
      "digest",
      "modelBillingRequired",
      "requiredCapabilities",
      "revision",
      "source",
      "stepId",
    ]);
    assert(binding.source !== "profile");
  }
});

test("binding failures attribute to the step or the workflow map, never both", async () => {
  // No billing: the model-requiring implement action is refused for both bindings.
  const transaction = await stubTransaction(["git", "shell", "web", "model"], {
    billing: false,
  });
  const result = await validateWorkflowBindings(transaction, orgId, {
    kind: "fixed",
    steps: [
      { id: "first", uses: "harness.implement", agentVersionId: stepAgent },
      { id: "second", uses: "harness.implement" },
    ],
    agents: { "harness.implement": workflowAgent },
  });
  assertEquals(result.bindings, []);
  const paths = result.errors.map(({ path }) => path);
  assert(paths.includes("/steps/0/agentVersionId"));
  assert(paths.includes("/agents/harness.implement"));
  assertFalse(JSON.stringify(result).includes(stepAgent));
});

test("unknown step-level version fails at the step pointer without echoing the id", async () => {
  const transaction = await stubTransaction(["git", "shell", "web", "model"], {
    agentIds: [],
  });
  const result = await validateWorkflowBindings(transaction, orgId, {
    kind: "fixed",
    steps: [
      { id: "first", uses: "harness.implement", agentVersionId: stepAgent },
    ],
  });
  assertEquals(
    result.errors.map(({ path, code }) => ({ path, code })),
    [{ path: "/steps/0/agentVersionId", code: "agent_version_unavailable" }],
  );
  assertEquals(result.bindings, []);
  assertFalse(JSON.stringify(result).includes(stepAgent));
});

test("unbound steps need no database round trip", async () => {
  const transaction = {
    query: () => Promise.reject(new Error("must not query")),
  } as unknown as PgTransactionClient;
  const result = await validateWorkflowBindings(transaction, orgId, {
    kind: "fixed",
    steps: [{ id: "impl", uses: "harness.implement" }],
  });
  assertEquals(result.errors, []);
  assertEquals(result.bindings[0].source, "none");
});

type Json = Record<string, unknown>;

const generated = JSON.parse(
  readFileSync(
    new URL(
      "../../packages/contracts/generated/contracts.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { schemas: Record<string, Json> };

const sorted = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort();

function enumOf(schema: Json, ...path: string[]): string[] {
  let node: Json = schema;
  for (const key of path) {
    const next = (node.properties as Record<string, Json> | undefined)?.[key];
    assert(next, `schema property ${key}`);
    node = next;
  }
  if (node.type === "array") node = node.items as Json;
  assert(Array.isArray(node.enum), `enum at ${path.join(".")}`);
  return sorted(node.enum as string[]);
}

const declarationOf = (actionId: (typeof WORKFLOW_ACTION_NAMES)[number]) => ({
  actionId,
  version: WORKFLOW_ACTION_REGISTRY_VERSION,
  ...WORKFLOW_ACTION_METADATA[actionId],
  capabilities: [...WORKFLOW_ACTION_METADATA[actionId].capabilities],
  retry: {
    ...WORKFLOW_ACTION_METADATA[actionId].retry,
    faults: [...WORKFLOW_ACTION_METADATA[actionId].retry.faults],
  },
  modelBillingRequired: WORKFLOW_ACTION_METADATA[actionId].capabilities
    .includes("model"),
});

test("transport declaration enums equal the registry value sets", () => {
  const all = WORKFLOW_ACTION_NAMES.map((name) =>
    WORKFLOW_ACTION_METADATA[name]
  );
  const expected = {
    actionId: sorted(WORKFLOW_ACTION_NAMES),
    capabilities: sorted([
      "browser",
      ...all.flatMap((entry) => entry.capabilities),
    ]),
    cancel: sorted(all.map((entry) => entry.cancel)),
    effectPolicy: sorted(all.map((entry) => entry.effectPolicy)),
    backoff: sorted(all.map((entry) => entry.retry.backoff)),
    faults: sorted(all.flatMap((entry) => entry.retry.faults)),
  };
  const declaration = generated.schemas.WorkflowActionDeclaration;
  const retry = generated.schemas.WorkflowActionRetry;
  assertEquals(enumOf(declaration, "actionId"), expected.actionId);
  assertEquals(enumOf(declaration, "capabilities"), expected.capabilities);
  assertEquals(enumOf(declaration, "cancel"), expected.cancel);
  assertEquals(enumOf(declaration, "effectPolicy"), expected.effectPolicy);
  assertEquals(enumOf(retry, "backoff"), expected.backoff);
  assertEquals(enumOf(retry, "faults"), expected.faults);
  assertEquals(
    enumOf(generated.schemas.WorkflowActionVersionPath, "actionId"),
    expected.actionId,
  );
  assertEquals(
    enumOf(generated.schemas.WorkflowStepBinding, "action"),
    expected.actionId,
  );
  assertEquals(
    enumOf(generated.schemas.WorkflowStepBinding, "requiredCapabilities"),
    expected.capabilities,
  );
  const zodSchema = contractSchemas.WorkflowActionDeclaration;
  for (const name of WORKFLOW_ACTION_NAMES) {
    assertEquals(zodSchema.safeParse(declarationOf(name)).success, true, name);
  }
  assertEquals(
    zodSchema.safeParse({ ...declarationOf("rpi.plan"), actionId: "nope" })
      .success,
    false,
  );
});

test("modelBillingRequired is true exactly when capabilities include model", () => {
  for (const name of WORKFLOW_ACTION_NAMES) {
    assertEquals(
      declarationOf(name).modelBillingRequired,
      (WORKFLOW_ACTION_METADATA[name].capabilities as readonly string[])
        .includes("model"),
      name,
    );
  }
  assertEquals(declarationOf("harness.implement").modelBillingRequired, true);
  assertEquals(declarationOf("workflow.noop").modelBillingRequired, false);
});

test("WorkflowStepBinding publishes four sources and a bare sha256 digest", () => {
  assertEquals(
    enumOf(generated.schemas.WorkflowStepBinding, "source"),
    ["none", "profile", "step", "workflow"],
  );
  const binding = {
    stepId: "implement",
    action: "harness.implement",
    source: "step",
    agentVersionId: stepAgent,
    revision: 1,
    digest,
    requiredCapabilities: ["git", "model"],
    modelBillingRequired: true,
  };
  const schema = contractSchemas.WorkflowStepBinding;
  assert(schema.safeParse(binding).success);
  assert(
    schema.safeParse({
      ...binding,
      source: "none",
      agentVersionId: null,
      revision: null,
      digest: null,
    }).success,
  );
  assertFalse(
    schema.safeParse({ ...binding, digest: `sha256:${digest}` }).success,
  );
  assertFalse(schema.safeParse({ ...binding, digest: "a".repeat(63) }).success);
  assertFalse(schema.safeParse({ ...binding, source: "default" }).success);
  assertFalse(schema.safeParse({ ...binding, model: "gpt" }).success);
});

const runtimeSet = [
  "agent.freeform",
  "artifact.publish",
  "coordination.split",
  "delivery.checkout_pull_request",
  "delivery.deploy",
  "delivery.health",
  "delivery.merge_target",
  "delivery.open_pull_request",
  "delivery.post_pull_request_review",
  "delivery.prepare",
  "delivery.push_run_branch",
  "document.write",
  "evaluation.check",
  "evaluation.score",
  "harness.implement",
  "harness.repair",
  "http.request",
  "human.approval",
  "human.ask",
  "memory.promote",
  "message.send",
  "people.tag",
  "quality.check",
  "review.independent",
  "rpi.design",
  "rpi.plan",
  "rpi.research",
  "secret.identity.read",
  "task.brief",
  "tool.call",
  "workflow.child_run",
  "workflow.noop",
  "workflow.start",
  "workflow.stop",
];
const validImplement = {
  repositoryId: "00000000-0000-4000-8000-0000000000a1",
  planArtifact: "00000000-0000-4000-8000-0000000000a2",
};

test("runtime registers the exact set and the dispatchable assertion rejects omissions", () => {
  assertEquals([...workflowRuntimeImplementedActions].sort(), runtimeSet);
  const runtime = createWorkflowActionRuntime();
  assertEquals(runtime.list().map(({ action }) => action).sort(), runtimeSet);
  const dispatchable = (name: string) => {
    try {
      workerActionCapabilities(name);
      return true;
    } catch {
      return false;
    }
  };
  for (const omitted of runtimeSet.filter((name) => dispatchable(name))) {
    const partial = new WorkflowActionRegistry();
    for (const entry of runtime.list()) {
      if (entry.action !== omitted) partial.register(entry);
    }
    assertThrows(
      () => assertDispatchableWorkflowActionsRegistered(partial, dispatchable),
      ImplementedActionRegistryError,
      omitted,
    );
  }
});

test("worker-dispatched declarations pin outputSchema to the registry and the worker contract", () => {
  const runtime = createWorkflowActionRuntime();
  for (const name of runtimeSet) {
    if (
      name === "workflow.noop" || name === "rpi.plan" ||
      name === "workflow.stop" || name === "human.approval" ||
      name === "tool.call" || name === "coordination.split" ||
      name === "people.tag" || name === "artifact.publish" ||
      name === "memory.promote" || name === "workflow.child_run" ||
      name === "workflow.start" || name === "human.ask" ||
      name === "http.request" || name === "message.send" ||
      name === "document.write" ||
      name.startsWith("delivery.")
    ) continue;
    const metadata = WORKFLOW_ACTION_METADATA[name as "quality.check"];
    const { handler } = runtime.get(name as "quality.check");
    assertEquals(handler.outputSchema, metadata.output);
    assertEquals(handler.inputSchema, metadata.input);
    assert(workerActionOutputSchema(name) !== undefined);
  }
});

test("harness.implement handler admits valid input and rejects model or unknown keys", () => {
  const { handle } = createWorkflowActionRuntime().get("harness.implement")
    .handler;
  const result = handle(validImplement) as Record<string, unknown>;
  assertEquals(result, {
    dispatch: "worker_job",
    action: "harness.implement",
    version: WORKFLOW_ACTION_REGISTRY_VERSION,
    input: validImplement,
  });
  assert(Object.isFrozen(result));
  assertThrows(() => handle({ ...validImplement, model: "x" }));
  assertThrows(() => handle({ ...validImplement, billing: {} }));
  assertThrows(() => handle({}));
});

test("rpi.plan is a worker job: its handler admits a design artifact and dispatches", () => {
  const { handle } = createWorkflowActionRuntime().get("rpi.plan").handler;
  const request = handle({ designArtifact: validImplement.planArtifact });
  assertEquals(request, {
    dispatch: "worker_job",
    action: "rpi.plan",
    version: 1,
    input: { designArtifact: validImplement.planArtifact },
  });
  // Only the registered input: no design artifact, no job.
  assertThrows(() => handle({}));
  assertThrows(() => handle({ designArtifact: "not-a-uuid" }));
  assertThrows(() =>
    handle({ designArtifact: validImplement.planArtifact, model: "x" })
  );
});

test("runtime and discovery construction fail on schema drift", () => {
  const { PlanInput: _omitted, ...drifted } = contractSchemas;
  assertThrows(
    () => createWorkflowActionRuntime(drifted),
    ImplementedActionRegistryError,
    "PlanInput",
  );
  assertThrows(
    () =>
      createWorkflowActionRoutes({
        publicBaseUrl: "https://bakery.test",
        browserSession: (_context, next) => next(),
        schemas: drifted,
      }),
    ImplementedActionRegistryError,
    "PlanInput",
  );
});

test("a delivery step handler validates its input and never runs the step itself (#43)", () => {
  const runtime = createWorkflowActionRuntime();
  const repositoryId = "00000000-0000-4000-8000-0000000000a1";
  const valid: Record<string, unknown> = {
    "delivery.prepare": {
      repositoryId,
      headSha: "a".repeat(40),
      profileRevision: 1,
    },
    "delivery.deploy": {
      releaseId: "r1",
      environment: "staging",
      effectKey: "k",
    },
    "delivery.health": { deploymentId: repositoryId },
  };
  for (const [name, input] of Object.entries(valid)) {
    const { handle } = runtime.get(name as "delivery.prepare").handler;
    const error = assertThrows(() => handle(input));
    assertEquals(
      (error as { params?: { reason?: string } }).params?.reason,
      "workflow_delivery_step_settled_by_engine",
      name,
    );
    // An input that is not the action's shape fails validation first.
    assertThrows(() => handle({ extra: true }));
  }
});

test("tool.call handler validates its input and never makes the call itself (#435)", () => {
  const { handle } = createWorkflowActionRuntime().get("tool.call").handler;
  const connectionId = "00000000-0000-4000-8000-0000000000a1";
  const error = assertThrows(() =>
    handle({
      connectionId,
      tool: "chat.post",
      toolVersion: 1,
      resourceId: connectionId,
      arguments: { text: "hi" },
    })
  );
  assertEquals(
    (error as { params?: { reason?: string } }).params?.reason,
    "workflow_tool_call_settled_by_engine",
  );
  // Only the registered input: no connection, no call; no unknown fields.
  assertThrows(() => handle({ tool: "chat.post", arguments: {} }));
  assertThrows(() =>
    handle({ connectionId, tool: "chat.post", arguments: {}, model: "x" })
  );
  assertThrows(() =>
    handle({ connectionId: "not-a-uuid", tool: "chat.post", arguments: {} })
  );
});
