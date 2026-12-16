import { test } from "node:test";
import { assert, assertEquals, assertNotEquals } from "../helpers/assert.ts";
import {
  compileWorkflowDocument,
  WORKFLOW_COMPILER_VERSION,
} from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";

// #30 slice B1: the compiler changes the shipped presets need, under one
// compiler version bump (1 -> 2): the `$delivery` reference root, a step
// `agentVersionId` for model actions, structured (contract-typed) run inputs,
// and the ordering rule for `$step` reads (#157).

const UUID = "00000000-0000-4000-8000-0000000000a1";
// Contains hex letters, so lower-casing a shouted copy of it changes the text.
const AGENT = "abcdefab-cdef-4abc-8def-abcdefabcdef";
const REPO = "$input.repositoryId";

type Step = Record<string, unknown>;
type Inputs = Record<string, unknown>;

const PRESET_INPUTS: Inputs = {
  repositoryId: { type: "uuid", required: true },
  brief: { type: "TaskBrief", required: true },
  instructions: { type: "string", required: true },
};

function workflow(steps: Step[], inputs: Inputs = PRESET_INPUTS) {
  return {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    name: "compiler-b1",
    description: "Exercises the slice B1 compiler changes.",
    inputs,
    steps,
  };
}

async function compile(
  steps: Step[],
  options: { inputs?: Inputs; typed?: boolean } = {},
) {
  return await compileWorkflowDocument(
    workflow(steps, options.inputs),
    options.typed === false
      ? undefined
      : { catalog: defaultWorkflowCompilerCatalog() },
  );
}

async function diagnose(
  steps: Step[],
  options: { inputs?: Inputs; typed?: boolean } = {},
) {
  const result = await compile(steps, options);
  return result.ok
    ? []
    : result.diagnostics.map(({ path, code }) => ({ path, code }));
}

const brief: Step = {
  id: "brief",
  uses: "task.brief",
  with: { brief: "$input.brief", repositoryId: REPO },
};
const implement: Step = {
  id: "implement",
  needs: ["brief"],
  uses: "harness.implement",
  with: {
    repositoryId: REPO,
    planArtifact: "$step.brief.artifact.versionId",
    instructions: "$input.instructions",
  },
};
const repair: Step = {
  id: "repair",
  needs: ["implement"],
  uses: "harness.repair",
  with: {
    repositoryId: REPO,
    revision: "$delivery.headSha",
    findings: "$delivery.blockingFindings",
    failedChecks: "$delivery.failedChecks",
  },
};
const check: Step = {
  id: "check",
  needs: ["repair"],
  uses: "quality.check",
  with: {
    repositoryId: REPO,
    revision: "$delivery.headSha",
    checks: "$delivery.checkIds",
  },
};
const review: Step = {
  id: "review",
  needs: ["check"],
  uses: "review.independent",
  with: {
    repositoryId: REPO,
    revision: "$delivery.headSha",
    evidence: "$step.check.checkRunIds",
  },
};
const REVIEWED = [brief, implement, repair, check, review];

// --- the version

test("the compiler version is 2, and the compiled document says so", async () => {
  assertEquals(WORKFLOW_COMPILER_VERSION, "2");
  const result = await compile([brief, implement]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  assertEquals(result.document.compilerVersion, 2);
});

// --- the $delivery root

test("the reviewed preset's shape compiles end to end against the live catalog", async () => {
  const result = await compile(REVIEWED);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  assertEquals(
    result.plan.steps.map((step) => `${step.position}:${step.qualifiedId}`),
    ["0:brief", "1:implement", "2:repair", "3:check", "4:review"],
  );
});

test("the plain coding preset's shape compiles against the live catalog", async () => {
  const result = await compile([brief, implement]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
});

test("a $delivery field that does not exist is refused at its path", async () => {
  assertEquals(
    await diagnose([
      brief,
      implement,
      {
        ...repair,
        with: { ...(repair.with as Step), revision: "$delivery.nope" },
      },
    ]),
    [{ path: "/steps/2/with/revision", code: "reference_field_unknown" }],
  );
});

test("a $delivery value of the wrong type is refused where it is read", async () => {
  // $delivery.headSha is text; delivery.prepare.profileRevision is an integer.
  assertEquals(
    await diagnose([{
      id: "prepare",
      uses: "delivery.prepare",
      with: {
        repositoryId: REPO,
        headSha: "$delivery.headSha",
        profileRevision: "$delivery.headSha",
      },
    }]),
    [{ path: "/steps/0/with/profileRevision", code: "type_mismatch" }],
  );
});

test("$delivery inside a longer text is ambiguous, like the other roots", async () => {
  assertEquals(
    await diagnose([
      brief,
      {
        ...implement,
        with: {
          ...(implement.with as Step),
          instructions: "build it, then compare with $delivery.headSha",
        },
      },
    ]),
    // Value-grammar errors point at the `with` object, as for `$input`/`$task`.
    [{ path: "/steps/1/with", code: "value_reference_ambiguous" }],
  );
});

test("$delivery reads add no ordering requirement of their own", async () => {
  // Only `needs` and authored order decide order. A $delivery read names run
  // state resolved at claim time, not an earlier step.
  const result = await compile([
    {
      id: "check",
      uses: "quality.check",
      with: {
        repositoryId: REPO,
        revision: "$delivery.headSha",
        checks: "$delivery.checkIds",
      },
    },
  ]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
});

test("without a catalog $delivery has no type to check, and reading it is not an error", async () => {
  assertEquals(
    await diagnose(
      [{
        id: "check",
        uses: "quality.check",
        with: {
          repositoryId: REPO,
          revision: "$delivery.headSha",
          checks: "$delivery.checkIds",
        },
      }],
      { typed: false },
    ),
    [],
  );
});

test("a catalog that does not describe $delivery refuses every read of it", async () => {
  const bare = {
    ...defaultWorkflowCompilerCatalog(),
    delivery: () => undefined,
  };
  const result = await compileWorkflowDocument(
    workflow([brief, implement, repair]),
    { catalog: bare },
  );
  assert(!result.ok);
  assertEquals(
    result.diagnostics.map(({ path, code }) => ({ path, code })),
    [
      { path: "/steps/2/with/revision", code: "reference_field_unknown" },
      { path: "/steps/2/with/findings", code: "reference_field_unknown" },
      { path: "/steps/2/with/failedChecks", code: "reference_field_unknown" },
    ],
  );
});

// --- structured run inputs

test("a TaskBrief input is typed by the contract: its fields are readable and typed", async () => {
  const result = await compile([
    brief,
    {
      id: "note",
      needs: ["brief"],
      uses: "harness.implement",
      with: {
        repositoryId: REPO,
        planArtifact: "$step.brief.artifact.versionId",
        instructions: "$input.brief.title",
      },
    },
  ]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
});

test("a field the TaskBrief contract does not have is refused", async () => {
  assertEquals(
    await diagnose([
      brief,
      {
        ...implement,
        with: {
          ...(implement.with as Step),
          instructions: "$input.brief.nope",
        },
      },
    ]),
    [{ path: "/steps/1/with/instructions", code: "reference_field_unknown" }],
  );
});

test("an optional structured input is nullable and cannot fill a required field", async () => {
  assertEquals(
    await diagnose(
      [brief],
      {
        inputs: {
          repositoryId: { type: "uuid", required: true },
          brief: { type: "TaskBrief", required: false },
        },
      },
    ),
    [{ path: "/steps/0/with/brief", code: "type_mismatch" }],
  );
});

test("a structured input must name a type the compiler knows, and takes no enum", async () => {
  assertEquals(
    await diagnose([brief], {
      inputs: {
        repositoryId: { type: "uuid", required: true },
        brief: { type: "Session", required: true },
      },
    }),
    [{ path: "/inputs/brief/type", code: "input_type_unsupported" }],
  );
  assertEquals(
    await diagnose([brief], {
      inputs: {
        repositoryId: { type: "uuid", required: true },
        brief: { type: "TaskBrief", required: true, enum: ["a"] },
      },
    }),
    [{ path: "/inputs/brief/enum", code: "input_type_unsupported" }],
  );
});

test("a catalog that cannot type a structured input reports it once, at the declaration", async () => {
  const noBrief = {
    ...defaultWorkflowCompilerCatalog(),
    inputType: () => undefined,
  };
  const result = await compileWorkflowDocument(
    workflow([
      {
        id: "note",
        uses: "workflow.noop",
        if: '$input.brief.title == "x" && $input.brief.nope == "y"',
      },
    ]),
    { catalog: noBrief },
  );
  assert(!result.ok);
  // One diagnostic on the declaration, none per read through it.
  assertEquals(
    result.diagnostics.map(({ path, code }) => ({ path, code })),
    [{ path: "/inputs/brief/type", code: "input_type_unsupported" }],
  );
});

test("without a catalog a structured input's fields are not an error to read", async () => {
  assertEquals(
    await diagnose(
      [{ id: "note", uses: "workflow.noop", if: '$input.brief.title == "x"' }],
      { typed: false },
    ),
    [],
  );
});

// --- the agent version of a step

const model = (extra: Step = {}): Step => ({
  id: "build",
  uses: "harness.implement",
  with: { repositoryId: REPO, planArtifact: UUID },
  ...extra,
});

test("a model action may select its agent version, and the plan carries it", async () => {
  const result = await compile([model({ agentVersionId: AGENT })]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  const step = result.plan.steps[0]!;
  assertEquals(step.agentVersionId, AGENT);
  const node = result.document.steps[0]!;
  assertEquals(node.kind === "action" ? node.agentVersionId : null, AGENT);
});

test("the selected agent version is part of the digest, and its case is not", async () => {
  const plain = await compile([model()]);
  const bound = await compile([model({ agentVersionId: AGENT })]);
  const upper = await compile([model({ agentVersionId: AGENT.toUpperCase() })]);
  const other = await compile([
    model({ agentVersionId: "abcdefab-cdef-4abc-8def-abcdefabcdee" }),
  ]);
  assert(plain.ok && bound.ok && upper.ok && other.ok);
  assertNotEquals(plain.digest, bound.digest);
  assertNotEquals(other.digest, bound.digest);
  assertEquals(upper.digest, bound.digest);
  assertEquals(plain.plan.steps[0]!.agentVersionId, undefined);
});

test("an action without the model capability may not select an agent version", async () => {
  for (
    const [action, withField] of [
      ["workflow.noop", undefined],
      ["task.brief", { brief: "$input.brief", repositoryId: REPO }],
      ["quality.check", {
        repositoryId: REPO,
        revision: "abc",
        checks: ["lint"],
      }],
    ] as const
  ) {
    assertEquals(
      await diagnose([{
        id: "step",
        uses: action,
        agentVersionId: AGENT,
        ...(withField ? { with: withField } : {}),
      }]),
      [{
        path: "/steps/0/agentVersionId",
        code: "step_agent_version_forbidden",
      }],
      action,
    );
  }
});

test("an agent version must be a uuid, and a container cannot take one", async () => {
  for (const bad of ["not-a-uuid", "", 7, null]) {
    assertEquals(
      await diagnose([model({ agentVersionId: bad })]),
      [{ path: "/steps/0/agentVersionId", code: "agent_binding_invalid" }],
      JSON.stringify(bad),
    );
  }
  assertEquals(
    await diagnose([{
      id: "group",
      agentVersionId: AGENT,
      steps: [{ id: "noop", uses: "workflow.noop" }],
    }]),
    [{ path: "/steps/0/agentVersionId", code: "step_agent_version_forbidden" }],
  );
});

test("an agent version is a uuid of version 1 to 8: versions 0 and 9 and the nil uuid are refused", async () => {
  for (
    const bad of [
      "123e4567-e89b-92d3-a456-426614174000",
      "123e4567-e89b-02d3-a456-426614174000",
      "00000000-0000-0000-0000-000000000000",
    ]
  ) {
    assertEquals(
      await diagnose([model({ agentVersionId: bad })], { typed: false }),
      [{ path: "/steps/0/agentVersionId", code: "agent_binding_invalid" }],
      bad,
    );
  }
  for (const version of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const good = `123e4567-e89b-${version}2d3-a456-426614174000`;
    assertEquals(
      await diagnose([model({ agentVersionId: good })], { typed: false }),
      [],
      good,
    );
  }
});

test("the capability rule needs no catalog: it reads the static registry", async () => {
  // A model action takes an id, a non-model action never does, and a malformed
  // id is refused, whether or not the compile has a catalog.
  assertEquals(
    await diagnose([model({ agentVersionId: AGENT })], { typed: false }),
    [],
  );
  assertEquals(
    await diagnose(
      [{ id: "step", uses: "workflow.noop", agentVersionId: AGENT }],
      { typed: false },
    ),
    [{ path: "/steps/0/agentVersionId", code: "step_agent_version_forbidden" }],
  );
  assertEquals(
    await diagnose([model({ agentVersionId: "nope" })], { typed: false }),
    [{ path: "/steps/0/agentVersionId", code: "agent_binding_invalid" }],
  );
});

// --- reads of other steps (#157): sequence order is execution order

test("a read of an earlier step needs no `needs` edge, and the plan runs the earlier step first", async () => {
  // doc 06: `needs` is a dependency constraint; sequence order remains the
  // execution order, so a read of an earlier sibling is ordered by position.
  const result = await compile([
    brief,
    {
      id: "implement",
      uses: "harness.implement",
      with: {
        repositoryId: REPO,
        planArtifact: "$step.brief.artifact.versionId",
      },
    },
  ]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  const order = result.plan.steps.map((step) => step.qualifiedId);
  assert(order.indexOf("brief") < order.indexOf("implement"));
  const positions = result.plan.steps.map((step) => step.position);
  assertEquals(positions, [...positions].sort((a, b) => a - b));
});

test("a side-effecting chain with no `needs` is ordered by the plan, which carries no `needs` list at all", async () => {
  // The case #157 was filed for: prepare builds a release, deploy rolls it out,
  // the deploy reads the release and declares no `needs`. The order has to come
  // from the read, and it does — but through the plan's own order, never through
  // a `needs` list an executor could schedule by. A plan step has no `needs`
  // field, so an executor that wanted to run these in parallel would have to
  // invent that; it cannot read it from an absent dependency.
  const deliveryInputs: Inputs = {
    repositoryId: { type: "uuid", required: true },
    headSha: { type: "string", required: true },
    profileRevision: { type: "integer", required: true },
  };
  const result = await compile([
    {
      id: "prepare",
      uses: "delivery.prepare",
      with: {
        repositoryId: REPO,
        headSha: "$input.headSha",
        profileRevision: "$input.profileRevision",
      },
    },
    {
      id: "deploy",
      uses: "delivery.deploy",
      with: {
        releaseId: "$step.prepare.releaseId",
        environment: "production",
      },
      effectKey: ["deploy", "$step.prepare.releaseId"],
    },
  ], { inputs: deliveryInputs });
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  assertEquals(
    result.plan.steps.map((step) => step.qualifiedId),
    ["prepare", "deploy"],
  );
  for (const step of result.plan.steps) {
    assertEquals(
      Object.hasOwn(step, "needs"),
      false,
      `${step.qualifiedId} carries a needs list`,
    );
  }
});

test("a read that names a step which is not a sibling is refused, never implied", async () => {
  // The decision recorded on #157: a read's first segment resolves among the
  // reader's siblings and ancestors, and what it names must complete first (doc
  // 06: an earlier sibling, or a descendant of one, or of an ancestor). A name
  // that resolves to nothing in that scope is a compile error — the compiler
  // never invents an edge, so a nested step's bare id is not silently picked up
  // from an outer scope.
  const nested: Step = { id: "early", steps: [brief] };
  assertEquals(
    await diagnose([nested, {
      id: "reader",
      uses: "harness.implement",
      with: {
        repositoryId: REPO,
        planArtifact: "$step.brief.artifact.versionId",
        instructions: "$input.instructions",
      },
    }]),
    [{ path: "/steps/1/with/planArtifact", code: "reference_step_unknown" }],
  );
});

test("a read of a step inside an earlier sibling is ordered by the plan, as doc 06 allows", async () => {
  // The accepted half of the rule, wider than "an ancestor": doc 06 allows a
  // read of an earlier sibling or of a descendant of one. The plan orders the
  // descendant's step before the reader, so the guarantee holds for it too.
  const result = await compile([
    { id: "early", steps: [brief] },
    {
      id: "reader",
      uses: "harness.implement",
      with: {
        repositoryId: REPO,
        planArtifact: "$step.early.brief.artifact.versionId",
        instructions: "$input.instructions",
      },
    },
  ]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  assertEquals(
    result.plan.steps.map((step) => step.qualifiedId),
    ["early.brief", "reader"],
  );
});

test("a read of a later step is refused, with or without a `needs` edge", async () => {
  const later: Step = {
    id: "implement",
    uses: "harness.implement",
    with: {
      repositoryId: REPO,
      planArtifact: "$step.brief.artifact.versionId",
    },
  };
  assertEquals(await diagnose([later, brief]), [
    { path: "/steps/0/with/planArtifact", code: "reference_future" },
  ]);
  assertEquals(await diagnose([{ ...later, needs: ["brief"] }, brief]), [
    { path: "/steps/0/needs/0", code: "needs_forward" },
    { path: "/steps/0/with/planArtifact", code: "reference_future" },
  ]);
});

test("a read of a step that may be skipped is refused unless the reader reaches it through `needs`", async () => {
  // doc 06: a guard on the read step must also guard the reader, and skipping
  // propagates only through `needs`. This is where a `needs` edge is required.
  const guarded: Step = { ...brief, if: '$input.instructions == "go"' };
  const reader: Step = {
    id: "implement",
    uses: "harness.implement",
    with: {
      repositoryId: REPO,
      planArtifact: "$step.brief.artifact.versionId",
    },
  };
  assertEquals(await diagnose([guarded, reader]), [
    { path: "/steps/1/with/planArtifact", code: "reference_skipped_step" },
  ]);
  const result = await compile([guarded, { ...reader, needs: ["brief"] }]);
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
});
