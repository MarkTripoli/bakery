import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  compileWorkflowDocument,
  nodeWorstCase,
  routeSeatCapacities,
  WORKFLOW_COMPILER_LIMITS,
  WorkflowRouteHandoffSchema,
  workflowSemanticDigest,
  workflowWorstCase,
} from "../../packages/contracts/src/workflow-compiler/mod.ts";
import { compiled, noop, workflow } from "../helpers/workflow-interpreter.ts";
import { deriveRunWorkspaceRequirement } from "../../apps/server/src/modules/work/run-steps.ts";

type Raw = Record<string, unknown>;

const seat = (id: string, handsTo: string[], extra: Raw = {}): Raw => ({
  id,
  uses: "workflow.noop",
  handsTo,
  ...extra,
});

const team = (body: Raw = {}, extra: Raw = {}): Raw => ({
  id: "team",
  route: {
    entry: "writer",
    maxHops: 4,
    exits: ["done", "dropped"],
    seats: [
      seat("writer", ["reviewer"]),
      seat("reviewer", ["writer", "done"]),
    ],
    ...body,
  },
  ...extra,
});

async function diagnose(steps: Raw[]) {
  const result = await compileWorkflowDocument(workflow(steps));
  assert(!result.ok, "expected the workflow to be refused");
  return result.diagnostics.map((item) => [item.code, item.path]);
}

Deno.test("a route compiles into seats that are ordinary action steps named for their seat", async () => {
  const document = await compiled([team()]);
  const node = document.steps[0]!;
  assert(node.kind === "route");
  assertEquals(node.entry, "writer");
  assertEquals(node.escalation, "writer");
  assertEquals(node.exits, ["done", "dropped"]);
  assertEquals(node.seats.map((item) => item.step.id), ["writer", "reviewer"]);
  assertEquals(node.seats.map((item) => item.step.role), [
    "writer",
    "reviewer",
  ]);
  assertEquals(node.seats.map((item) => item.step.kind), ["action", "action"]);
  assertEquals(node.seats[1]!.handsTo, ["done", "writer"]);
});

Deno.test("a route refuses a bad shape", async () => {
  assertEquals(await diagnose([{ id: "team", route: [] }]), [[
    "route_shape_invalid",
    "/steps/0/route",
  ]]);
  const missing = await diagnose([{ id: "team", route: { seats: [] } }]);
  assertEquals(missing.map(([code]) => code).sort(), [
    "field_missing",
    "field_missing",
    "field_missing",
    "route_seats_invalid",
  ]);
  assertEquals(
    await diagnose([
      team({ seats: [seat("writer", []), seat("reviewer", ["done"])] }),
    ]),
    [["route_shape_invalid", "/steps/0/route/seats/0/handsTo"]],
  );
  const extra = await diagnose([
    team({ seats: [seat("writer", ["done"], { role: "boss" })] }),
  ]);
  assertEquals(extra.map(([code]) => code), ["field_unknown"]);
});

Deno.test("a route checks its hop limit, seat count and exits", async () => {
  for (const maxHops of [0, 51, 2.5, "3"]) {
    assertEquals(await diagnose([team({ maxHops })]), [[
      "route_max_hops_invalid",
      "/steps/0/route/maxHops",
    ]]);
  }
  const many = Array.from(
    { length: WORKFLOW_COMPILER_LIMITS.routeSeats + 1 },
    (_, index) => seat(`seat_${index}`, ["done"]),
  );
  assertEquals(await diagnose([team({ seats: many })]), [[
    "route_seats_invalid",
    "/steps/0/route/seats",
  ]]);
  for (
    const exits of [[], ["done", "done"], ["escalate"], ["blocked"], [
      "a1",
      "a2",
      "a3",
      "a4",
      "a5",
      "a6",
      "a7",
      "a8",
      "a9",
    ]]
  ) {
    assertEquals(await diagnose([team({ exits })]), [[
      "route_exits_invalid",
      "/steps/0/route/exits",
    ]]);
  }
});

Deno.test("a route checks its ping-pong limit and keeps one it names", async () => {
  for (const maxPingPong of [0, 51, 1.5, "2"]) {
    assertEquals(await diagnose([team({ maxPingPong })]), [[
      "route_ping_pong_invalid",
      "/steps/0/route/maxPingPong",
    ]]);
  }
  const [named] = (await compiled([team({ maxPingPong: 2 })])).steps;
  assert(named?.kind === "route");
  assertEquals(named.maxPingPong, 2);
  const [absent] = (await compiled([team()])).steps;
  assert(absent?.kind === "route");
  assertEquals("maxPingPong" in absent, false);
});

Deno.test("a route reserves escalate and blocked as seat ids and keeps seat and exit ids apart", async () => {
  const reserved = await diagnose([
    team({ entry: "escalate", seats: [seat("escalate", ["done"])] }),
  ]);
  assertEquals(reserved.map(([code]) => code), ["node_id_reserved"]);
  assertEquals(
    await diagnose([
      team({ exits: ["writer"], seats: [seat("writer", ["writer"])] }),
    ]),
    [["route_name_conflict", "/steps/0/route/seats/0/id"]],
  );
  const duplicate = await diagnose([
    team({ seats: [seat("writer", ["done"]), seat("writer", ["done"])] }),
  ]);
  assertEquals(duplicate.map(([code]) => code), ["node_id_duplicate"]);
});

Deno.test("a route names only its own seats and exits", async () => {
  assertEquals(await diagnose([team({ entry: "editor" })]), [[
    "route_seat_unknown",
    "/steps/0/route/entry",
  ]]);
  assertEquals(await diagnose([team({ escalation: "editor" })]), [[
    "route_seat_unknown",
    "/steps/0/route/escalation",
  ]]);
  assertEquals(
    await diagnose([team({
      seats: [
        seat("writer", ["reviewer"]),
        seat("reviewer", ["editor", "done"]),
      ],
    })]),
    [["route_target_unknown", "/steps/0/route/seats/1/handsTo/0"]],
  );
});

Deno.test("every seat and some exit must be reachable from the entry", async () => {
  assertEquals(
    await diagnose([team({
      seats: [
        seat("writer", ["done"]),
        seat("reviewer", ["writer"]),
      ],
    })]),
    [["route_seat_unreachable", "/steps/0/route/seats/1"]],
  );
  assertEquals(
    await diagnose([team({
      seats: [seat("writer", ["reviewer"]), seat("reviewer", ["writer"])],
    })]),
    [["route_exit_unreachable", "/steps/0/route"]],
  );
  await compiled([team({
    escalation: "reviewer",
    seats: [seat("writer", ["done"]), seat("reviewer", ["done"])],
  })]);
});

Deno.test("seats times maxHops, an extra turn each and the deciding visit may not exceed the expanded step limit", async () => {
  const seats = Array.from(
    { length: 20 },
    (_, index) =>
      seat(`seat_${index}`, index < 19 ? [`seat_${index + 1}`] : ["done"], {
        timeout: "1s",
      }),
  );
  await compiled([team({ entry: "seat_0", maxHops: 29, seats })]);
  assertEquals(
    await diagnose([team({ entry: "seat_0", maxHops: 30, seats })]),
    [["route_expansion_exceeded", "/steps/0/route/maxHops"]],
  );
});

Deno.test("a seat reads what the route reads but never another seat, and later steps read the route's exports", async () => {
  await compiled([
    noop("prepare"),
    team({
      seats: [
        seat("writer", ["reviewer"], {
          with: { brief: "$step.prepare.brief" },
        }),
        seat("reviewer", ["writer", "done"], {
          with: { topic: "$input.topic" },
        }),
      ],
    }, { needs: ["prepare"] }),
    noop("report", {
      with: {
        exit: "$step.team.exit",
        hops: "$step.team.hops",
        summary: "$step.team.summary",
      },
    }),
  ], { topic: { type: "string", required: true } });
  const sibling = await diagnose([team({
    seats: [
      seat("writer", ["reviewer"]),
      seat("reviewer", ["writer", "done"], {
        with: { draft: "$step.team.writer.text" },
      }),
    ],
  })]);
  assertEquals(sibling.map(([code]) => code), ["reference_route_scope"]);
  const bare = await diagnose([team({
    seats: [
      seat("writer", ["reviewer"]),
      seat("reviewer", ["writer", "done"], {
        with: { draft: "$step.writer.text" },
      }),
    ],
  })]);
  assertEquals(bare.map(([code]) => code), ["reference_step_unknown"]);
  const ownRoute = await diagnose([team({
    seats: [
      seat("writer", ["reviewer"], { with: { exit: "$step.team.exit" } }),
      seat("reviewer", ["writer", "done"]),
    ],
  })]);
  assertEquals(ownRoute.map(([code]) => code), ["reference_future"]);
  const inside = await diagnose([
    team(),
    noop("report", { with: { draft: "$step.team.writer.text" } }),
  ]);
  assertEquals(inside.map(([code]) => code), ["reference_route_scope"]);
});

Deno.test("a route's worst case counts maxHops, an extra turn per seat and the deciding visit at the largest seat, and every seat is in the plan per visit", async () => {
  const result = await compileWorkflowDocument(workflow([team()]));
  assert(result.ok);
  const plan = result.plan.steps.map((step) => ({
    key: step.keyTemplate,
    loops: step.loops,
  }));
  assertEquals(plan, [
    {
      key: "team@n.writer",
      loops: [{ kind: "route", repeat: "team", max: 7, seed: false }],
    },
    {
      key: "team@n.reviewer",
      loops: [{ kind: "route", repeat: "team", max: 7, seed: false }],
    },
  ]);
  const node = result.document.steps[0]!;
  const slow = nodeWorstCase(node);
  assertEquals(slow.steps, 7);
  const heavier = await compiled([team({
    seats: [
      seat("writer", ["reviewer"], { limits: { maxCostUsd: 2 } }),
      seat("reviewer", ["writer", "done"]),
    ],
  })]);
  const worst = nodeWorstCase(heavier.steps[0]!);
  assertEquals(worst.steps, 7);
  assertEquals(worst.costUsd, 14);
  assertEquals(result.plan.worstCase, workflowWorstCase(result.document));
});

Deno.test("documents without a route keep their digest", async () => {
  const document = await compiled([
    noop("first"),
    noop("second", { needs: ["first"], with: { n: "$step.first.n" } }),
  ]);
  assertEquals(
    await workflowSemanticDigest(document),
    DIGEST_WITHOUT_ROUTE,
  );
  assertNotEquals(
    await workflowSemanticDigest(await compiled([team()])),
    DIGEST_WITHOUT_ROUTE,
  );
});

Deno.test("the handoff contract carries a target and a bounded summary", () => {
  assert(WorkflowRouteHandoffSchema.description);
  assert(
    WorkflowRouteHandoffSchema.safeParse({ to: "done", summary: "ok" }).success,
  );
  assert(
    !WorkflowRouteHandoffSchema.safeParse({ to: "done", summary: "" }).success,
  );
  assert(
    !WorkflowRouteHandoffSchema.safeParse({
      to: "done",
      summary: "x".repeat(1201),
    }).success,
  );
  assert(!WorkflowRouteHandoffSchema.safeParse({ to: "done" }).success);
});

const DIGEST_WITHOUT_ROUTE =
  "98bbf924ce20e7ec63b22e138ffe19c6c6f0724b56db20b34a743dec542a9176";

Deno.test("a route seat's action and workspace count toward what the run needs", () => {
  const onlySeat = (extra: Raw) => ({
    steps: [team({
      seats: [seat("writer", ["done"], extra)],
    })],
  });
  assertEquals(deriveRunWorkspaceRequirement(onlySeat({})), {
    required: false,
    workspaces: [],
    reason: "no_step_declares_a_workspace",
  });
  assertEquals(
    deriveRunWorkspaceRequirement(onlySeat({ uses: "harness.implement" }))
      .required,
    true,
  );
  assertEquals(
    deriveRunWorkspaceRequirement(
      onlySeat({ workspace: { name: "notes", access: "write" } }),
    ).workspaces,
    [{ name: "notes", access: "write" }],
  );
});

Deno.test("a finding on a called workflow's route seat points at the call", async () => {
  const child = "11111111-1111-4111-8111-111111111111";
  const writer = {
    id: "write",
    uses: "workflow.noop",
    files: { write: ["workspace"] },
  };
  const parent = {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    steps: [noop("first"), {
      id: "each",
      forEach: {
        items: ["a", "b"],
        as: "item",
        max: 3,
        maxConcurrency: 2,
        steps: [{ id: "research", call: { workflow: child } }],
      },
    }],
  };
  const childWith = (steps: Raw[]) => ({
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    steps,
  });
  for (
    const steps of [
      [writer],
      [{
        id: "team",
        route: {
          entry: "write",
          maxHops: 2,
          exits: ["done"],
          seats: [{ ...writer, handsTo: ["done"] }],
        },
      }],
    ]
  ) {
    const result = await compileWorkflowDocument(parent, {
      workflows: new Map([[child, childWith(steps)]]),
    });
    assert(!result.ok);
    assertEquals(
      result.diagnostics.map((item) => [item.code, item.path]),
      [["for_each_parallel_workspace_write", "/steps/1/forEach/steps/0/files"]],
    );
  }
});

Deno.test("a route keeps the gates it names and has none otherwise", async () => {
  const [gated] = (await compiled([
    team({
      gates: [
        { to: "done", after: ["reviewer", "writer"] },
        { to: "reviewer", after: ["writer"] },
      ],
    }),
  ])).steps;
  assert(gated!.kind === "route");
  assertEquals(gated.gates, [
    { to: "done", after: ["reviewer", "writer"] },
    { to: "reviewer", after: ["writer"] },
  ]);
  const [plain] = (await compiled([team()])).steps;
  assert(plain!.kind === "route");
  assertEquals("gates" in plain, false);
});

Deno.test("a route refuses a gate that is not whole", async () => {
  const gatePath = "/steps/0/route/gates/0";
  const bad: unknown[] = [
    [],
    "done",
    [{ to: "done" }],
    [{ to: "done", after: [] }],
    [{ to: "done", after: ["writer", "writer"] }],
    [{ to: "done", after: ["done"] }],
    [{ to: 4, after: ["writer"] }],
    [{ to: "done", after: [4] }],
  ];
  for (const gates of bad) {
    const [first] = await diagnose([team({ gates })]);
    assertEquals(first![0], "route_gate_invalid", JSON.stringify(gates));
    assert(String(first![1]).startsWith("/steps/0/route/gates"));
  }
  assertEquals(
    await diagnose([
      team({ gates: [{ to: "done", after: ["writer"], x: 1 }] }),
    ]),
    [["field_unknown", gatePath]],
  );
  assertEquals(
    await diagnose([team({
      gates: [
        { to: "done", after: ["writer"] },
        { to: "done", after: ["reviewer"] },
      ],
    })]),
    [["route_gate_invalid", "/steps/0/route/gates"]],
  );
});

Deno.test("a route refuses a gate on, or waiting for, a name it does not have", async () => {
  assertEquals(
    await diagnose([team({ gates: [{ to: "elsewhere", after: ["writer"] }] })]),
    [["route_gate_invalid", "/steps/0/route/gates/0"]],
  );
  assertEquals(
    await diagnose([team({ gates: [{ to: "done", after: ["nobody"] }] })]),
    [["route_gate_invalid", "/steps/0/route/gates/0"]],
  );
  assertEquals(
    await diagnose([team({ gates: [{ to: "done", after: ["dropped"] }] })]),
    [["route_gate_invalid", "/steps/0/route/gates/0"]],
  );
});

Deno.test("a route refuses gates that wait on each other", async () => {
  assertEquals(
    await diagnose([team({
      gates: [
        { to: "writer", after: ["reviewer"] },
        { to: "reviewer", after: ["writer"] },
      ],
    })]),
    [["route_gate_cycle", "/steps/0/route/gates/0"]],
  );
});

Deno.test("a seat keeps the capacity it declares and has none otherwise", async () => {
  const document = await compiled([team({
    seats: [
      seat("writer", ["reviewer"], { capacity: 3 }),
      seat("reviewer", ["writer", "done"]),
    ],
  })]);
  const node = document.steps[0]!;
  assert(node.kind === "route");
  assertEquals(node.seats.map((item) => item.capacity), [3, undefined]);
  assertEquals("capacity" in node.seats[1]!, false);
  assertEquals(node.seats[0]!.step.id, "writer");
});

Deno.test("seat capacities are keyed by the seat step's qualified id, inside containers too", async () => {
  const document = await compiled([
    team({
      seats: [
        seat("writer", ["reviewer"], { capacity: 2 }),
        seat("reviewer", ["writer", "done"], { capacity: 8 }),
      ],
    }),
    {
      id: "wrap",
      steps: [team({
        seats: [
          seat("writer", ["reviewer"]),
          seat("reviewer", ["writer", "done"], { capacity: 1 }),
        ],
      }, { id: "inner" })],
    },
  ]);
  assertEquals(
    [...routeSeatCapacities(document)].sort(([a], [b]) => a.localeCompare(b)),
    [
      ["team.reviewer", 8],
      ["team.writer", 2],
      ["wrap.inner.reviewer", 1],
    ],
  );
});

Deno.test("a seat refuses a capacity that is not a whole number from 1 to 8", async () => {
  for (const capacity of [0, 9, 1.5, "3", null, -1]) {
    const [first] = await diagnose([team({
      seats: [
        seat("writer", ["reviewer"], { capacity }),
        seat("reviewer", ["writer", "done"]),
      ],
    })]);
    assertEquals(first, [
      "route_shape_invalid",
      "/steps/0/route/seats/0/capacity",
    ], JSON.stringify(capacity));
  }
});

Deno.test("a route keeps its team limits and counter limits and leaves them out when absent", async () => {
  const [limited] = (await compiled([team({
    maxActiveItems: 12,
    maxSessions: 8,
    counterLimits: [{
      counter: "open_pull_requests",
      max: 8,
      seats: [
        "writer",
      ],
    }],
  })])).steps;
  assert(limited?.kind === "route");
  assertEquals(limited.maxActiveItems, 12);
  assertEquals(limited.maxSessions, 8);
  assertEquals(limited.counterLimits, [{
    counter: "open_pull_requests",
    max: 8,
    seats: ["writer"],
  }]);
  const [open] = (await compiled([team()])).steps;
  assert(open?.kind === "route");
  for (const key of ["maxActiveItems", "maxSessions", "counterLimits"]) {
    assertEquals(key in open, false, key);
  }
});

Deno.test("a route refuses team limits outside their bounds", async () => {
  for (const key of ["maxActiveItems", "maxSessions"]) {
    for (const value of [0, 101, 1.5, "3", null]) {
      assertEquals(await diagnose([team({ [key]: value })]), [[
        "route_limit_invalid",
        `/steps/0/route/${key}`,
      ]]);
    }
  }
});

Deno.test("a route refuses a counter limit with an unknown counter, bad max or seat", async () => {
  const limit = (extra: Raw = {}) => ({
    counter: "items_held",
    max: 2,
    seats: ["writer"],
    ...extra,
  });
  const cases: [unknown, string, string][] = [
    [[], "route_limit_invalid", ""],
    [[limit({ counter: "stars" })], "route_counter_invalid", "/0/counter"],
    [[limit({ max: 0 })], "route_limit_invalid", "/0"],
    [[limit({ max: 1001 })], "route_limit_invalid", "/0"],
    [[limit({ seats: [] })], "route_limit_invalid", "/0"],
    [[limit({ seats: ["writer", "writer"] })], "route_limit_invalid", "/0"],
    [[limit({ seats: ["nobody"] })], "route_limit_invalid", "/0/seats"],
    [[limit(), limit({ max: 3 })], "route_counter_invalid", ""],
  ];
  for (const [counterLimits, code, suffix] of cases) {
    assertEquals(
      await diagnose([team({ counterLimits })]),
      [[code, `/steps/0/route/counterLimits${suffix}`]],
      JSON.stringify(counterLimits),
    );
  }
});

Deno.test("a person's seat cannot keep the run going on request changes", async () => {
  const person = (settings: Raw) =>
    team({
      seats: [
        seat("writer", ["reviewer"]),
        seat("reviewer", ["writer", "done"], {
          uses: "human.approval",
          with: { prompt: "Review the draft.", ...settings },
        }),
      ],
    });
  assertEquals(await diagnose([person({ onRequestChanges: "continue" })]), [
    [
      "route_seat_changes_continue",
      "/steps/0/route/seats/1/with/onRequestChanges",
    ],
  ]);
  const ending = await compileWorkflowDocument(
    workflow([person({ onRequestChanges: "end_run" })]),
  );
  assert(ending.ok);
});

const HELPER = "11111111-1111-4111-8111-111111111111";
const GRAND = "22222222-2222-4222-8222-222222222222";
const OWN = "33333333-3333-4333-8333-333333333333";

const helperWorkflow = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  inputs: { topic: { type: "string", required: true } },
  outputs: { summary: "$step.write.summary" },
  steps: [{
    id: "write",
    uses: "workflow.noop",
    with: { text: "$input.topic" },
  }],
};

const workflowSeat = (call: Raw, handsTo = ["done"]): Raw => ({
  id: "helper",
  call,
  handsTo,
});

const helperTeam = (call: Raw): Raw =>
  team({
    seats: [
      seat("writer", ["helper"]),
      workflowSeat(call, ["writer", "done"]),
    ],
  });

const compileWith = (
  steps: Raw[],
  workflows: Record<string, unknown>,
  ownVersions: readonly string[] = [],
) =>
  compileWorkflowDocument(
    workflow(steps, { topic: { type: "string", required: true } }),
    {
      workflows: new Map(Object.entries(workflows)),
      ownVersions: new Set(ownVersions),
    },
  );

const refusals = (result: Awaited<ReturnType<typeof compileWith>>) =>
  result.ok ? [] : result.diagnostics.map((item) => [item.code, item.path]);

Deno.test("a workflow seat compiles to a workflow.child_run step that pins the version and passes its inputs", async () => {
  const result = await compileWith(
    [helperTeam({ workflow: HELPER, with: { topic: "$input.topic" } })],
    { [HELPER]: helperWorkflow },
  );
  assert(result.ok, JSON.stringify(refusals(result)));
  const node = result.document.steps[0]!;
  assert(node.kind === "route");
  const helper = node.seats[1]!;
  assertEquals(helper.handsTo, ["done", "writer"]);
  assertEquals(helper.step.id, "helper");
  assertEquals(helper.step.role, "helper");
  assertEquals(helper.step.action, "workflow.child_run");
  assertEquals(helper.step.with, {
    kind: "object",
    fields: {
      version: { kind: "literal", value: HELPER },
      with: {
        kind: "object",
        fields: { topic: { kind: "ref", root: "input", path: ["topic"] } },
      },
    },
  });
  assertEquals(
    result.plan.steps.some((step) => step.qualifiedId.endsWith("write")),
    false,
  );
});

Deno.test("a workflow seat refuses a version not on offer and inputs that do not bind", async () => {
  assertEquals(
    refusals(await compileWith([helperTeam({ workflow: HELPER })], {})),
    [["call_version_unavailable", "/steps/0/route/seats/1/call/workflow"]],
  );
  assertEquals(
    refusals(
      await compileWith([helperTeam({ workflow: HELPER })], {
        [HELPER]: helperWorkflow,
      }),
    ).map(([code]) => code),
    ["call_input_missing"],
  );
  assertEquals(
    refusals(
      await compileWith(
        [helperTeam({ workflow: HELPER, with: { topic: "x", color: "red" } })],
        { [HELPER]: helperWorkflow },
      ),
    ).map(([code]) => code),
    ["call_input_unknown"],
  );
});

Deno.test("a workflow seat cannot end up running the workflow it sits in", async () => {
  const direct = await compileWith(
    [helperTeam({ workflow: OWN, with: { topic: "x" } })],
    { [OWN]: helperWorkflow },
    [OWN],
  );
  assertEquals(refusals(direct), [[
    "route_seat_runs_itself",
    "/steps/0/route/seats/1/call/workflow",
  ]]);
  const throughSeat = {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    inputs: helperWorkflow.inputs,
    steps: [{
      id: "inner",
      route: {
        entry: "again",
        maxHops: 2,
        exits: ["done"],
        seats: [{ id: "again", call: { workflow: GRAND }, handsTo: ["done"] }],
      },
    }],
  };
  const throughCall = {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    steps: [{ id: "deeper", call: { workflow: OWN } }],
  };
  const ownLeaf = {
    apiVersion: "bakery.dev/v1",
    kind: "workflow",
    steps: [noop("leaf")],
  };
  const transitive = await compileWith(
    [helperTeam({ workflow: HELPER, with: { topic: "x" } })],
    { [HELPER]: throughSeat, [GRAND]: throughCall, [OWN]: ownLeaf },
    [OWN],
  );
  assertEquals(refusals(transitive), [[
    "route_seat_runs_itself",
    "/steps/0/route/seats/1/call/workflow",
  ]]);
  const elsewhere = await compileWith(
    [helperTeam({ workflow: HELPER, with: { topic: "x" } })],
    { [HELPER]: throughSeat, [GRAND]: throughCall, [OWN]: ownLeaf },
  );
  assert(elsewhere.ok, JSON.stringify(refusals(elsewhere)));
});

Deno.test("a call outside a seat is still inlined beside a workflow seat", async () => {
  const result = await compileWith(
    [
      { id: "research", call: { workflow: HELPER, with: { topic: "x" } } },
      {
        ...helperTeam({ workflow: HELPER, with: { topic: "y" } }),
        needs: ["research"],
      },
    ],
    { [HELPER]: helperWorkflow },
  );
  assert(result.ok, JSON.stringify(refusals(result)));
  const [research, route] = result.document.steps;
  assertEquals(research!.kind, "sequence");
  assert(route!.kind === "route");
  assertEquals(route.seats[1]!.step.action, "workflow.child_run");
  assert(
    result.plan.steps.some((step) => step.qualifiedId === "research.write"),
  );
});

Deno.test("a workflow seat names either uses or call, not both", async () => {
  const both = await compileWith(
    [team({
      seats: [
        seat("writer", ["helper"]),
        {
          ...workflowSeat({ workflow: HELPER, with: { topic: "x" } }),
          uses: "workflow.noop",
        },
      ],
    })],
    { [HELPER]: helperWorkflow },
  );
  assertEquals(refusals(both).map(([code]) => code), ["route_shape_invalid"]);
});

const HELPER_VERSION = "11111111-1111-4111-8111-111111111111";
const handoffHelperWorkflow = {
  apiVersion: "bakery.dev/v1",
  kind: "workflow",
  inputs: { topic: { type: "string", required: true } },
  outputs: { summary: "$step.write.summary" },
  steps: [{
    id: "write",
    uses: "workflow.noop",
    with: { text: "$input.topic" },
  }],
};

async function compileHelperSeat(given: Raw) {
  return await compileWorkflowDocument(
    workflow([{
      id: "team",
      route: {
        entry: "writer",
        maxHops: 4,
        exits: ["done"],
        seats: [
          seat("writer", ["helper"]),
          {
            id: "helper",
            call: { workflow: HELPER_VERSION, with: given },
            handsTo: ["done"],
          },
        ],
      },
    }], { topic: { type: "string", required: true } }),
    {
      workflows: new Map([[HELPER_VERSION, handoffHelperWorkflow]]),
      ownVersions: new Set(),
    },
  );
}

Deno.test("a workflow seat binds $handoff.summary as an input the visit fills", async () => {
  const result = await compileHelperSeat({ topic: "$handoff.summary" });
  assert(result.ok);
  const node = result.document.steps[0]!;
  assert(node.kind === "route");
  assertEquals(JSON.parse(JSON.stringify(node.seats[1]!.step.with)), {
    kind: "literal",
    value: { version: HELPER_VERSION, with: {}, handoff: ["topic"] },
  });
});

Deno.test("a workflow seat passes a file form through for the visit to resolve", async () => {
  const result = await compileHelperSeat({ topic: { file: "brief.md" } });
  assert(result.ok);
  const node = result.document.steps[0]!;
  assert(node.kind === "route");
  assertEquals(JSON.parse(JSON.stringify(node.seats[1]!.step.with)), {
    kind: "literal",
    value: { version: HELPER_VERSION, with: { topic: { file: "brief.md" } } },
  });
});

Deno.test("$handoff.summary is refused outside a workflow seat", async () => {
  const codes = await diagnose([
    { id: "plain", uses: "workflow.noop", with: { text: "$handoff.summary" } },
  ]);
  assert(codes.some(([code]) => code === "reference_root_unknown"));
});
