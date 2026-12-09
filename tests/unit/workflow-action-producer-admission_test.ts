import { test } from "node:test";
import { assertEquals, assertThrows } from "../helpers/assert.ts";
import { StandardError } from "../../packages/contracts/src/http.ts";
import {
  assertWorkflowWorkerContract,
  WORKFLOW_ACTION_METADATA,
  WorkflowActionRegistryError,
} from "../../packages/contracts/src/workflow-action-registry.ts";
import {
  assertActionAgentPolicy,
  assertActionInput,
  workflowActionBinding,
  workflowActionCapabilities,
} from "../../packages/persistence/src/action-admission.ts";
import {
  actionAndInputFromPlanDispatch,
  actionAndInputFromSnapshot,
  executionJobInputFitsTransport,
  executionJobInputMatchesSnapshot,
} from "../../packages/persistence/src/repository-admission.ts";
import { workflowRequiresRepository } from "../../apps/server/src/modules/work/run-steps.ts";

const quality: ("git" | "shell")[] = ["git", "shell"];

test("resolved action input uses its registered contract, including transport-only builtins", () => {
  assertActionInput("quality.check", {
    repositoryId: crypto.randomUUID(),
    revision: "HEAD",
    checks: ["fmt"],
  });
  assertActionInput("mcp.discover", { connectionId: crypto.randomUUID() });
});

for (
  const [label, input] of [
    ["wrong action", { researchArtifact: crypto.randomUUID() }],
    ["unresolved template", {
      repositoryId: "$task.repositoryId",
      revision: "HEAD",
      checks: ["fmt"],
    }],
    ["unknown field", {
      repositoryId: crypto.randomUUID(),
      revision: "HEAD",
      checks: ["fmt"],
      extra: true,
    }],
    ["injected server context", {
      repositoryId: crypto.randomUUID(),
      revision: "HEAD",
      checks: ["fmt"],
      repositoryProfile: {},
    }],
  ] as const
) {
  test(`resolved action input rejects ${label} without an assignment envelope`, () => {
    assertThrows(
      () => assertActionInput("quality.check", input),
      StandardError,
      "STATE_CONFLICT",
    );
  });
}

test("resolved input validation fails closed for an unavailable action", () => {
  assertThrows(
    () => assertActionInput("unknown.action", {}),
    StandardError,
    "STATE_CONFLICT",
  );
});

test("rpi.research is admitted with its registered worker capabilities and input (#24)", () => {
  assertEquals(workflowActionCapabilities("rpi.research"), ["model", "web"]);
  assertActionInput("rpi.research", {
    taskId: crypto.randomUUID(),
    repositoryId: crypto.randomUUID(),
  });
  assertThrows(
    () => assertActionInput("rpi.research", { taskId: crypto.randomUUID() }),
  );
});

test("workflow producer retains registry capabilities when requirements are empty or additive", () => {
  assertEquals(workflowActionCapabilities("quality.check"), quality);
  assertEquals(workflowActionCapabilities("quality.check", []), quality);
  assertEquals(workflowActionCapabilities("quality.check", ["web", "git"]), [
    ...quality,
    "web",
  ]);
});

// `workflow.noop` and `rpi.research` moved OUT of this list: both are
// runtime-implemented, so admission answers for them now.
for (const action of ["unknown.action"]) {
  test(`workflow producer rejects unavailable or control-only action ${action}`, () => {
    assertThrows(
      () => workflowActionCapabilities(action),
      StandardError,
      "STATE_CONFLICT",
    );
  });
}

for (
  const declared of [
    null,
    "git",
    {},
    ["unknown"],
    ["Git"],
    ["git", "git"],
    Array(101).fill("git"),
  ]
) {
  test(`workflow producer rejects malformed requirements ${JSON.stringify(declared).slice(0, 60)}`, () => {
    assertThrows(
      () => workflowActionCapabilities("quality.check", declared),
      StandardError,
      "STATE_CONFLICT",
    );
  });
}

test("browser stays a valid declared requirement: a check job queued with it still admits and still asks for it", () => {
  assertEquals(
    actionAndInputFromPlanDispatch({
      snapshot: {},
      dispatch: {
        action: "quality.check",
        input: {},
        requires: ["browser", "git", "shell"],
      },
    }).requiredCapabilities,
    [...quality, "browser"],
  );
});

test("existing transport-only builtins retain registered admission without inventing public metadata", () => {
  for (
    const action of [
      "mcp.discover",
      "repository.inspect",
    ]
  ) {
    const binding = workflowActionBinding(action);
    assertEquals(binding.registryVersion, null);
    assertEquals(binding.metadata, null);
    assertEquals(binding.capabilities, workflowActionCapabilities(action));
  }
});

test("nonmodel agent permissions may narrow but never omit required capabilities", () => {
  assertActionAgentPolicy(quality, null);
  assertActionAgentPolicy(quality, { harness: "pi" });
  assertActionAgentPolicy(quality, {
    harness: "pi",
    allowedCapabilities: quality,
  });
  assertThrows(
    () =>
      assertActionAgentPolicy(quality, {
        harness: "pi",
        allowedCapabilities: ["git"],
      }),
    StandardError,
    "STATE_CONFLICT",
  );
  assertThrows(
    () =>
      assertActionAgentPolicy([...quality, "web"], {
        harness: "pi",
        allowedCapabilities: quality,
      }),
    StandardError,
    "STATE_CONFLICT",
  );
});

test("model policy requires explicit immutable agent and billing", () => {
  assertThrows(
    () => assertActionAgentPolicy(["model"], null),
    StandardError,
    "STATE_CONFLICT",
  );
  assertThrows(
    () => assertActionAgentPolicy(["model"], { harness: "pi" }),
    StandardError,
    "STATE_CONFLICT",
  );
});

test("registered git requirements cannot be removed by omitting requires", () => {
  for (
    const step of [
      { id: "quality", uses: "quality.check" },
      { id: "quality", uses: "quality.check", requires: [] },
    ]
  ) {
    assertEquals(workflowRequiresRepository({ steps: [step] }), true);
  }
});

test("frozen action metadata and version are checked instead of selecting a new default", () => {
  const binding = workflowActionBinding("quality.check", ["web"]);
  const row = {
    stepKey: "quality",
    repositoryId: null,
    stepOutputs: {},
    runSnapshot: {
      workflow: {
        normalizedSpec: {
          steps: [{
            id: "quality",
            uses: "quality.check",
            requires: ["web"],
            with: {},
          }],
        },
      },
      stepActions: { quality: binding },
    },
  };
  assertEquals(binding.registryVersion, 1);
  assertEquals(binding.metadata, WORKFLOW_ACTION_METADATA["quality.check"]);
  assertEquals(actionAndInputFromSnapshot(row).requiredCapabilities, [
    ...quality,
    "web",
  ]);
  for (
    const changed of [
      { ...binding, registryVersion: 2 },
      { ...binding, action: "rpi.design" },
      { ...binding, capabilities: [] },
      { ...binding, metadata: { ...binding.metadata, input: "DesignInput" } },
    ]
  ) {
    assertThrows(
      () =>
        actionAndInputFromSnapshot({
          ...row,
          runSnapshot: {
            ...row.runSnapshot,
            stepActions: { quality: changed },
          },
        }),
      StandardError,
      "STATE_CONFLICT",
    );
  }
});

const metadata = WORKFLOW_ACTION_METADATA["quality.check"];
const contract = {
  inputSchema: metadata.input,
  outputSchema: metadata.output,
  capabilities: metadata.capabilities,
};
test("existing worker contract agrees with published registry metadata", () => {
  assertWorkflowWorkerContract("quality.check", contract);
});
for (
  const [field, value] of [
    ["inputSchema", "DesignInput"],
    ["outputSchema", "ArtifactOutput"],
    ["capabilities", ["git"]],
    ["capabilities", [...quality, "model"]],
  ] as const
) {
  test(`worker registration mismatch rejects ${field} ${JSON.stringify(value)}`, () => {
    assertThrows(
      () =>
        assertWorkflowWorkerContract("quality.check", {
          ...contract,
          [field]: value,
        }),
      WorkflowActionRegistryError,
      "Worker contract does not match published action metadata",
    );
  });
}

test("harness.implement input carries the frozen brief as bounded instructions", () => {
  const repositoryId = crypto.randomUUID();
  const planArtifact = crypto.randomUUID();
  const resolve = (brief: unknown, instructions?: string) =>
    actionAndInputFromSnapshot({
      runSnapshot: {
        inputs: instructions === undefined
          ? { brief }
          : { brief, instructions },
        workflow: {
          normalizedSpec: {
            steps: [{
              id: "implement",
              uses: "harness.implement",
              with: {
                repositoryId: "$task.repositoryId",
                planArtifact: "$step.brief.artifact.versionId",
              },
            }],
          },
        },
      },
      stepKey: "implement",
      stepOutputs: { brief: { artifact: { versionId: planArtifact } } },
      repositoryId,
    }).input as Record<string, unknown>;
  const resolved = resolve({
    title: "Add greeting",
    description: "Write hello.txt",
    taskType: "feature",
  });
  assertEquals(
    resolved.instructions,
    "Task: Add greeting\n\nWrite hello.txt",
  );
  assertActionInput("harness.implement", resolved);
  const long = resolve({ title: "t", description: "x".repeat(40_000) });
  assertEquals((long.instructions as string).length, 32_000);
  assertActionInput("harness.implement", long);
  assertEquals(
    Object.hasOwn(resolve({ title: " ", description: "" }), "instructions"),
    false,
  );
  assertEquals(
    resolve({ title: "Add greeting", description: "" }, "Task: frozen text")
      .instructions,
    "Task: frozen text",
  );
});

test("brief instructions are cut on a code point, stay within the bound and carry the shared truncation marker", () => {
  const bounded = actionAndInputFromSnapshot({
    runSnapshot: {
      inputs: {
        brief: {
          title: "Multibyte emoji",
          description: "\u{1F600}".repeat(20_000),
        },
      },
      workflow: {
        normalizedSpec: {
          steps: [{
            id: "implement",
            uses: "harness.implement",
            with: {
              repositoryId: "$task.repositoryId",
              planArtifact: "$step.brief.artifact.versionId",
            },
          }],
        },
      },
    },
    stepKey: "implement",
    stepOutputs: {
      brief: { artifact: { versionId: crypto.randomUUID() } },
    },
    repositoryId: crypto.randomUUID(),
  }).input as Record<string, unknown>;
  const text = bounded.instructions as string;
  assertEquals(text.isWellFormed(), true);
  assertEquals(text.length <= 32_000, true);
  assertEquals(text.startsWith("Task: Multibyte emoji\n\n"), true);
  assertEquals(text.endsWith("\n[truncated]"), true);
  assertActionInput("harness.implement", bounded);
});

const implementStep = (
  inputs: Record<string, unknown>,
  withInput: Record<string, unknown> = {},
) => ({
  runSnapshot: {
    inputs,
    workflow: {
      normalizedSpec: {
        steps: [{
          id: "implement",
          uses: "harness.implement",
          with: {
            repositoryId: "$task.repositoryId",
            planArtifact: "$step.brief.artifact.versionId",
            ...withInput,
          },
        }],
      },
    },
  },
  stepKey: "implement",
  stepOutputs: { brief: { artifact: { versionId: crypto.randomUUID() } } },
  repositoryId: crypto.randomUUID(),
});

for (
  const [label, character] of [
    ["control characters", "\u0001"],
    ["multi-byte emoji", "\u{1F600}"],
  ] as const
) {
  test(`hand-written instructions of ${label} are cut to what the job input holds`, () => {
    const written = character.repeat(32_000 / character.length);
    const step = implementStep({}, { instructions: written });
    const input = actionAndInputFromSnapshot(step).input as Record<
      string,
      unknown
    >;
    const text = input.instructions as string;
    assertEquals(executionJobInputFitsTransport(input), true);
    assertEquals(text.isWellFormed(), true);
    assertEquals(
      text === written || text.endsWith("\n[truncated]"),
      true,
    );
    assertEquals(
      written.startsWith(text.replace("\n[truncated]", "")),
      true,
    );
    assertEquals(
      executionJobInputMatchesSnapshot(step, "harness.implement", input),
      true,
    );
  });
}

test("a job stored with the earlier 4000-character brief rendering still matches its snapshot", () => {
  const step = implementStep({
    brief: { title: "Long", description: "x".repeat(20_000) },
  });
  const current = actionAndInputFromSnapshot(step).input as Record<
    string,
    unknown
  >;
  const earlier = {
    ...current,
    instructions: `Task: Long\n\n${"x".repeat(20_000)}`.slice(0, 3_988) +
      "\n[truncated]",
  };
  for (const input of [current, earlier]) {
    assertEquals(
      executionJobInputMatchesSnapshot(step, "harness.implement", input),
      true,
    );
  }
  assertEquals(
    executionJobInputMatchesSnapshot(step, "harness.implement", {
      ...earlier,
      instructions: earlier.instructions.replace("x", "y"),
    }),
    false,
  );
});
