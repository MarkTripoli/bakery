import { test } from "node:test";
import { assert, assertEquals, assertThrows } from "../helpers/assert.ts";
import { contractSchemas } from "../../packages/contracts/src/contracts.ts";
import { compileWorkflowDocumentDetailed } from "../../packages/contracts/src/workflow-compiler/compile.ts";
import { defaultWorkflowCompilerCatalog } from "../../packages/contracts/src/workflow-compiler/default-catalog.ts";
import {
  coordinationOriginKey,
  coordinationPlanDigest,
  CoordinationPlanOriginSchema,
  CoordinationPlanSpecSchema,
  projectLaneStatuses,
  resolveCoordinationPlan,
  SPLIT_FACT_KIND,
  SplitFactSchema,
  validateCoordinationStructure,
} from "../../apps/server/src/modules/work/coordination-plan.ts";
import {
  type ConsumedInput,
  findStaleLanes,
  type FinishedRunInputs,
  hasStaleUpstream,
  latestCompletedRunInputs,
  outputLookupKey,
} from "../../apps/server/src/modules/work/coordination-stale.ts";
import {
  findParallelNode,
  lowerParallelNode,
  raiseToParallelNode,
  WorkflowMappingError,
} from "../../apps/server/src/modules/work/coordination-workflow.ts";
import {
  fourLaneSpec,
  fourLaneWorkflowDocument,
} from "../helpers/coordination-fixture.ts";

// --- Saved-workflow mapper ---------------------------------------------------

/** The authored fixture compiled as from-workflow compiles it (#66), then its node. */
const node = async () => {
  const { result } = await compileWorkflowDocumentDetailed(
    fourLaneWorkflowDocument(),
    { catalog: defaultWorkflowCompilerCatalog() },
  );
  assert(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return findParallelNode(result.document, "delivery");
};

/** The lanes without what only a workflow author writes, as an ad hoc request sends them. */
const withoutAuthored = (spec: ReturnType<typeof lowerParallelNode>) => ({
  ...spec,
  lanes: spec.lanes.map(({ authored: _authored, ...lane }) => lane),
});

test("the lowering turns a parallel node into the spec an ad hoc request would send, plus what the author wrote", async () => {
  const mapped = lowerParallelNode(await node());
  assertEquals(withoutAuthored(mapped), fourLaneSpec());
  assertEquals(mapped.lanes.map((lane) => lane.authored?.id), [
    "contract",
    "web",
    "mobile",
    "integration",
  ]);
  assertEquals(
    validateCoordinationStructure(CoordinationPlanSpecSchema.parse(mapped)),
    [],
  );
});

test("a lowered workflow and the same ad hoc request have one plan digest and one digest per lane", async () => {
  const aliases = fourLaneSpec().lanes.map((lane) => lane.repositoryAlias);
  const repositories = aliases.map((alias) =>
    [alias, [{ repositoryId: crypto.randomUUID(), role: alias }]] as const
  );
  const everywhere = {
    aliases: new Map(repositories),
    applicationRepositoryIds: new Set(
      repositories.map(([, [candidate]]) => candidate.repositoryId),
    ),
    linkedRepositoryIds: null,
  };
  const digests = async (input: unknown) => {
    const spec = CoordinationPlanSpecSchema.parse(input);
    const lanes = await resolveCoordinationPlan(spec, everywhere);
    return [
      await coordinationPlanDigest(spec),
      ...lanes.map((lane) => lane.laneDigest),
    ];
  };
  assertEquals(
    await digests(lowerParallelNode(await node())),
    await digests(fourLaneSpec()),
  );
});

test("raising a lowered node gives back the node the author wrote (#422)", async () => {
  const original = await node();
  const lowered = lowerParallelNode(original);
  const raised = raiseToParallelNode(lowered, original.id);
  const owned = (n: typeof original) => ({
    kind: n.kind,
    id: n.id,
    maxConcurrency: n.maxConcurrency,
    join: n.join,
    failurePolicy: n.failurePolicy,
    lanes: n.lanes.map((lane) => ({
      id: lane.id,
      needs: lane.needs,
      workspace: lane.workspace,
      steps: lane.steps,
    })),
    outputs: n.outputs,
  });
  assertEquals(owned(raised), owned(original));
  // Lowering again is the same split: nothing was lost on the way back.
  assertEquals(lowerParallelNode(raised), lowered);
});

test("an author's lanes, an ad hoc request and a split step input are one bakery.split fact (#422)", async () => {
  assertEquals(SPLIT_FACT_KIND, "bakery.split");
  assert(SplitFactSchema === CoordinationPlanSpecSchema);
  const lowered = lowerParallelNode(await node());
  assert(SplitFactSchema.safeParse(lowered).success);
  assert(SplitFactSchema.safeParse(fourLaneSpec()).success);
  // The step carries the fact whole: what goes in is what the plan is made from.
  const input = contractSchemas.SplitInput.parse({ split: lowered });
  assertEquals(SplitFactSchema.parse(input.split), lowered);
  // A fact that is not a plan is not a split.
  assert(!SplitFactSchema.safeParse({ lanes: [], maxConcurrency: 1 }).success);
});

test("an authored id and export name that normalization changes survive the round trip", () => {
  const original = findParallelNode({
    steps: [{
      kind: "parallel",
      id: "p",
      maxConcurrency: 2,
      join: "all-required",
      failurePolicy: "stop-dependent",
      lanes: [
        { id: "Build_Api", needs: [], workspace: "api", steps: [] },
        {
          id: "web_app",
          needs: ["Build_Api"],
          workspace: "web",
          steps: [{ kind: "action", id: "go", action: "workflow.noop" }],
        },
      ],
      outputs: { Build_Api: { Out_Name: { kind: "literal", value: 1 } } },
    }],
  }, "p");
  const lowered = lowerParallelNode(original);
  assertEquals(lowered.lanes.map((lane) => lane.key), ["build-api", "web-app"]);
  const raised = raiseToParallelNode(lowered, "p");
  assertEquals(raised.lanes.map((lane) => lane.id), ["Build_Api", "web_app"]);
  assertEquals(raised.lanes[1].needs, ["Build_Api"]);
  assertEquals(raised.outputs, original.outputs);
  assertEquals(raised.lanes[1].steps, original.lanes[1].steps);
});

test("a split composed without a workflow raises to a node with its keys for ids", () => {
  const raised = raiseToParallelNode(
    CoordinationPlanSpecSchema.parse(fourLaneSpec()),
    "split",
  );
  assertEquals(raised.lanes.map((lane) => lane.id), [
    "contract",
    "web",
    "mobile",
    "integration",
  ]);
  assertEquals(raised.lanes[3].needs, ["mobile", "web"]);
  assertEquals(raised.lanes[0].steps, []);
  assertEquals(Object.keys(raised.outputs), ["contract", "web", "mobile"]);
});

test("a lane whose authored steps or exports are over the bound is refused, never cut; one at the bound passes the schema too (#422)", () => {
  const nodeWith = (steps: unknown[], outputs: Record<string, unknown> = {}) =>
    findParallelNode({
      steps: [{
        kind: "parallel",
        id: "p",
        maxConcurrency: 1,
        join: "all-required",
        failurePolicy: "stop-dependent",
        lanes: [{ id: "a", needs: [], workspace: "api", steps }],
        outputs,
      }],
    }, "p");
  const step = (extra: Record<string, unknown> = {}) => ({
    kind: "action",
    id: "x",
    action: "workflow.noop",
    ...extra,
  });
  const refused = (node: ReturnType<typeof nodeWith>) => {
    const error = assertThrows(
      () => lowerParallelNode(node),
      WorkflowMappingError,
    );
    assertEquals(error.code, "workflow_node_exceeds_coordination_limits");
    return error.path;
  };

  // Over 32 KiB of JSON in plain text.
  assertEquals(
    refused(nodeWith([step({ pad: "a".repeat(33_000) })])).slice(-1),
    ["steps"],
  );
  // The bound is bytes, not characters: 12,000 three-byte characters are 36,000
  // bytes of JSON, far under 32,768 characters.
  assertEquals(
    refused(nodeWith([step({ pad: "\u3042".repeat(12_000) })])).slice(-1),
    ["steps"],
  );
  // More than 200 steps, each tiny.
  assertEquals(
    refused(nodeWith(Array.from({ length: 201 }, () => step()))).slice(-1),
    ["steps"],
  );
  // Exports are measured in bytes too: 3,000 three-byte characters are 9,000
  // bytes against 8,192.
  assertEquals(
    refused(nodeWith([], {
      a: { big: { kind: "literal", value: "\u3042".repeat(3_000) } },
    })).slice(-1),
    ["outputs"],
  );

  // What the mapper accepts the schema accepts: exactly 200 steps lowers, and
  // the lowered spec parses.
  const atTheBound = lowerParallelNode(
    nodeWith(Array.from({ length: 200 }, () => step())),
  );
  assert(
    CoordinationPlanSpecSchema.safeParse(atTheBound).success,
    "a lane at the bound must pass the schema the mapper feeds",
  );
});

test("the mapper normalizes ids and export names and refuses what it cannot map", () => {
  const withLanes = (lanes: unknown[], outputs: Record<string, unknown> = {}) =>
    findParallelNode({
      steps: [{
        kind: "parallel",
        id: "p",
        maxConcurrency: 2,
        join: "all-required",
        failurePolicy: "stop-dependent",
        lanes,
        outputs,
      }],
    }, "p");
  const lane = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    needs: [],
    workspace: "api",
    steps: [],
    ...extra,
  });
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      assert(error instanceof WorkflowMappingError);
      return error.code;
    }
    throw new Error("expected a mapping error");
  };

  const mapped = lowerParallelNode(withLanes(
    [
      lane("Build_Api"),
      lane("web_app", { needs: ["Build_Api"], workspace: "web" }),
    ],
    { Build_Api: { Out_Name: {} } },
  ));
  assertEquals(mapped.lanes.map((l) => l.key), ["build-api", "web-app"]);
  assertEquals(mapped.lanes[0].outputs.map((o) => o.key), ["out-name"]);
  assertEquals(mapped.lanes[1].prerequisites, ["build-api"]);
  assertEquals(mapped.lanes[1].inputs, [
    { fromLane: "build-api", outputKey: "out-name" },
  ]);
  assertEquals(
    mapped.lanes[0].title,
    "Build_Api",
    "title keeps the authored id",
  );

  assertEquals(
    code(() => lowerParallelNode(withLanes([lane("1bad")]))),
    "workflow_lane_key_unmappable",
  );
  assertEquals(
    code(() => lowerParallelNode(withLanes([lane("a_b"), lane("a-b")]))),
    "workflow_lane_key_unmappable",
    "two ids that normalize to one key collide",
  );
  assertEquals(
    code(() =>
      lowerParallelNode(
        withLanes([lane("a", { workspace: "my_repo" })]),
      )
    ),
    "workflow_lane_key_unmappable",
    "an alias is never renamed",
  );
  assertEquals(
    code(() =>
      lowerParallelNode(
        withLanes([lane("a", { workspace: "my.repo" })]),
      )
    ),
    "workflow_lane_key_unmappable",
  );
  assertEquals(
    code(() =>
      lowerParallelNode(withLanes([lane("a", { workspace: undefined })]))
    ),
    "workflow_lane_key_unmappable",
    "a split gives each lane its own repository, so a lane must name one",
  );
  const manyOutputs = Object.fromEntries(
    Array.from({ length: 17 }, (_, i) => [`out${i}`, {}]),
  );
  assertEquals(
    code(() => lowerParallelNode(withLanes([lane("a")], { a: manyOutputs }))),
    "workflow_node_exceeds_coordination_limits",
  );
  const fan = Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [`k${i}`, {}]),
  );
  const consumers = withLanes(
    [
      ...Array.from({ length: 5 }, (_, i) => lane(`s${i}`)),
      lane("sink", { needs: ["s0", "s1", "s2", "s3", "s4"] }),
    ],
    Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`s${i}`, fan]),
    ),
  );
  assertEquals(
    code(() => lowerParallelNode(consumers)),
    "workflow_node_exceeds_coordination_limits",
    "5 lanes x 8 outputs is 40 inputs, over the 32 limit",
  );
});

test("a node that is missing or not parallel is refused with a typed error", () => {
  const document = fourLaneWorkflowDocument();
  for (const nodeId of ["define", "nowhere", "contract"]) {
    const error = assertThrows(
      () => findParallelNode(document, nodeId),
      WorkflowMappingError,
    );
    assertEquals(error.code, "workflow_node_not_parallel");
  }
});

test("the lane instructions render step ids and action names in authored order", () => {
  const mapped = lowerParallelNode(findParallelNode({
    steps: [{
      kind: "parallel",
      id: "p",
      maxConcurrency: 1,
      join: "all-required",
      failurePolicy: "stop-dependent",
      lanes: [{
        id: "only",
        needs: [],
        workspace: "api",
        steps: [
          { kind: "action", id: "zeta", action: "agent.implement" },
          {
            kind: "sequence",
            id: "inner",
            steps: [{ kind: "action", id: "alpha", action: "repo.verify" }],
          },
        ],
      }],
      outputs: {},
    }],
  }, "p"));
  assertEquals(
    mapped.lanes[0].instructions,
    "Workflow lane only, steps in order:\n- zeta: agent.implement\n- inner (sequence)\n  - alpha: repo.verify",
  );
});

// --- Origin ------------------------------------------------------------------

test("origin accepts the three kinds and refuses a non-https or oversized ticket link", async () => {
  const ok = [
    { kind: "ad_hoc" },
    { kind: "ticket", provider: "jira", reference: "BAK-1" },
    {
      kind: "ticket",
      provider: "github",
      reference: "12",
      url: "https://github.com/o/r/issues/12",
    },
    {
      kind: "saved_workflow",
      workflowId: crypto.randomUUID(),
      workflowVersionId: crypto.randomUUID(),
      nodeId: "delivery",
    },
  ];
  for (const origin of ok) {
    assert(CoordinationPlanOriginSchema.safeParse(origin).success);
  }
  const base = { kind: "ticket", provider: "jira", reference: "BAK-1" };
  for (
    const bad of [
      { ...base, url: "http://x.test/1" },
      { ...base, url: "ftp://x.test/1" },
      { ...base, url: "not a url" },
      { ...base, url: `https://x.test/${"a".repeat(2048)}` },
      { ...base, reference: "" },
      { ...base, extra: 1 },
      { kind: "ad_hoc", extra: 1 },
      { kind: "other" },
    ]
  ) {
    assertEquals(CoordinationPlanOriginSchema.safeParse(bad).success, false);
  }
  assertEquals(
    await coordinationOriginKey({
      kind: "ticket",
      provider: "a",
      reference: "b",
    }),
    await coordinationOriginKey(
      { reference: "b", provider: "a", kind: "ticket" } as never,
    ),
    "key order never changes origin equality",
  );
});

// --- Stale check -------------------------------------------------------------

const input = (
  fromLane: string,
  outputKey: string,
  artifactVersionId: string,
  sha256 = "s-" + artifactVersionId,
): ConsumedInput => ({ fromLane, outputKey, artifactVersionId, sha256 });

const current = (
  entries: [string, string, string | null][],
) =>
  new Map(
    entries.map(([lane, output, version]) => [
      outputLookupKey(lane, output),
      version === null ? null : { versionId: version, sha256: "s-" + version },
    ]),
  );

test("a completed lane is stale when a consumed version is no longer current", () => {
  const lanes = [
    {
      key: "a",
      prerequisites: [],
      completed: true,
      expectsInputs: false,
      consumed: [],
    },
    {
      key: "b",
      prerequisites: ["a"],
      completed: true,
      expectsInputs: true,
      consumed: [input("a", "x", "v1")],
    },
    {
      key: "c",
      prerequisites: ["b"],
      completed: true,
      expectsInputs: true,
      consumed: [input("b", "y", "w1")],
    },
  ];
  assertEquals(
    findStaleLanes(lanes, current([["a", "x", "v1"], ["b", "y", "w1"]])),
    new Set(),
  );
  assertEquals(
    findStaleLanes(lanes, current([["a", "x", "v2"], ["b", "y", "w1"]])),
    new Set(["b"]),
    "only the direct consumer is stale",
  );
  assertEquals(
    findStaleLanes(lanes, current([["a", "x", null], ["b", "y", "w1"]])),
    new Set(["b"]),
    "a vanished output is stale",
  );
  const sameVersionOtherHash = new Map([
    [outputLookupKey("a", "x"), { versionId: "v1", sha256: "other" }],
    [outputLookupKey("b", "y"), { versionId: "w1", sha256: "s-w1" }],
  ]);
  assertEquals(findStaleLanes(lanes, sameVersionOtherHash), new Set(["b"]));
  assertEquals(
    findStaleLanes(
      lanes.map((l) => ({ ...l, completed: l.key !== "b" })),
      current([["a", "x", "v2"], ["b", "y", "w1"]]),
    ),
    new Set(),
    "a lane whose child has not completed is never stale",
  );
});

test("a completed lane that declares inputs but recorded none is stale", () => {
  const lane = (expectsInputs: boolean) => [{
    key: "b",
    prerequisites: ["a"],
    completed: true,
    expectsInputs,
    consumed: [],
  }];
  assertEquals(findStaleLanes(lane(true), current([])), new Set(["b"]));
  assertEquals(
    findStaleLanes(lane(false), current([])),
    new Set(),
    "a lane that declares no inputs has nothing to be stale against",
  );
});

test("a follow-up run that completed later supplies the consumed inputs", () => {
  const run = (
    id: string,
    status: string,
    finishedAt: string | null,
    inputs: ConsumedInput[],
  ): FinishedRunInputs => ({
    id,
    status,
    finishedAt,
    createdAt: "2026-10-28T00:00:00.000000Z",
    inputs,
  });
  const first = run("r1", "completed", "2026-10-28T01:00:00.000000Z", [
    input("a", "x", "v1"),
  ]);
  const followUp = run("r2", "completed", "2026-10-28T02:00:00.000000Z", [
    input("a", "x", "v2"),
  ]);
  const failed = run("r3", "failed", "2026-10-28T03:00:00.000000Z", [
    input("a", "x", "v3"),
  ]);
  assertEquals(latestCompletedRunInputs([first, followUp, failed]), [
    input("a", "x", "v2"),
  ]);
  assertEquals(latestCompletedRunInputs([followUp, first]), [
    input("a", "x", "v2"),
  ]);
  assertEquals(latestCompletedRunInputs([failed]), []);
  const lanes = [{
    key: "b",
    prerequisites: ["a"],
    completed: true,
    expectsInputs: true,
    consumed: latestCompletedRunInputs([first, followUp]),
  }];
  assertEquals(
    findStaleLanes(lanes, current([["a", "x", "v2"]])),
    new Set(),
    "the follow-up run consumed the current version, so the lane is current",
  );
});

test("a stale lane anywhere upstream blocks a dependant in a three-lane chain A -> B -> C", () => {
  const prerequisites = new Map<string, readonly string[]>([
    ["a", []],
    ["b", ["a"]],
    ["c", ["b"]],
  ]);
  assertEquals(hasStaleUpstream("c", prerequisites, new Set(["b"])), true);
  assertEquals(
    hasStaleUpstream("c", prerequisites, new Set(["a"])),
    true,
    "transitive: A is two lanes upstream of C",
  );
  assertEquals(hasStaleUpstream("b", prerequisites, new Set(["a"])), true);
  assertEquals(
    hasStaleUpstream("b", prerequisites, new Set(["c"])),
    false,
    "a downstream lane never blocks an upstream one",
  );
  assertEquals(
    hasStaleUpstream("c", prerequisites, new Set(["c"])),
    false,
    "a lane's own staleness is rework, not an upstream block",
  );
  assertEquals(
    hasStaleUpstream("a", prerequisites, new Set(["a", "b"])),
    false,
  );
});

// --- Projection with stale lanes ----------------------------------------------

test("projection keeps the parent open while a lane is stale and holds its dependants", () => {
  const lane = (
    key: string,
    status: Parameters<typeof projectLaneStatuses>[0][number]["status"],
    prerequisites: string[] = [],
  ) => ({ key, status, prerequisites });
  const open = projectLaneStatuses([
    lane("a", "completed"),
    lane("b", "stale", ["a"]),
    lane("c", "completed", ["b"]),
  ]);
  assertEquals(open.plan, "materialized", "stale is not completed");
  assertEquals(open.lanes.get("b"), "stale");

  const held = projectLaneStatuses([
    lane("a", "stale"),
    lane("b", "completed", ["a"]),
    lane("c", "ready", ["b"]),
  ]);
  assertEquals(
    held.lanes.get("c"),
    "waiting",
    "a stale lane two levels up keeps a ready lane from starting",
  );

  const failed = projectLaneStatuses([
    lane("a", "completed"),
    lane("b", "stale", ["a"]),
    lane("c", "failed", ["a"]),
  ]);
  assertEquals(
    failed.plan,
    "partially_delivered",
    "a failed lane still decides the outcome and stale evidence counts as delivered",
  );
  assertEquals(
    projectLaneStatuses([lane("a", "completed"), lane("b", "completed", ["a"])])
      .plan,
    "completed",
  );
});
