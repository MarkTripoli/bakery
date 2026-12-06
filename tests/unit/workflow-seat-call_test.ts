import { assertEquals } from "@std/assert";
import {
  callOf,
  carriedInputs,
  declaredInputsOf,
  defaultInputs,
  fillSeat,
  fixedValueOf,
  readSeatCall,
  seatProblemAt,
  sourceOf,
  unsetInputs,
} from "../../apps/web/src/pages/library/seat-call.ts";
import {
  applyEdits,
  editorReducer,
  editorStateOf,
} from "../../apps/web/src/pages/library/editor-state.ts";
import { treeOf } from "../../apps/web/src/pages/library/workflow-tree.ts";

const VERSION = "11111111-1111-4111-8111-111111111111";

Deno.test("a seat call reads back as it was written", () => {
  const written = {
    workflow: VERSION,
    with: {
      brief: "$handoff.summary",
      spec: { file: "docs/spec.md" },
      limit: 3,
      draft: true,
      title: "Weekly",
    },
  };
  const read = readSeatCall(written);
  assertEquals(read?.inputs.brief, { kind: "handoff" });
  assertEquals(read?.inputs.spec, { kind: "file", path: "docs/spec.md" });
  assertEquals(read?.inputs.limit, { kind: "fixed", value: 3 });
  assertEquals(callOf(read!), written);
});

Deno.test("a value the editor cannot show is kept as it is", () => {
  const written = {
    workflow: VERSION,
    with: { topic: "$input.topic", rows: [1] },
  };
  const read = readSeatCall(written);
  assertEquals(read?.inputs.topic.kind, "other");
  assertEquals(read?.inputs.rows.kind, "other");
  assertEquals(callOf(read!), written);
});

Deno.test("a call with no workflow is not a seat call", () => {
  assertEquals(readSeatCall({ slug: "x" }), null);
  assertEquals(readSeatCall(undefined), null);
});

Deno.test("a call with no inputs writes no with", () => {
  assertEquals(callOf({ workflow: VERSION, inputs: {} }), {
    workflow: VERSION,
  });
});

Deno.test("sources of every kind round trip", () => {
  for (
    const value of ["$handoff.summary", { file: "a.md" }, "text", 4, false]
  ) {
    assertEquals(callOf({ workflow: "w", inputs: { x: sourceOf(value) } }), {
      workflow: "w",
      with: { x: value },
    });
  }
});

Deno.test("declared inputs come from the version's inputs", () => {
  assertEquals(
    declaredInputsOf({
      inputs: {
        handoff: { type: "string", required: true },
        limit: { type: "integer", required: false },
      },
    }),
    [
      { name: "handoff", type: "string", required: true },
      { name: "limit", type: "integer", required: false },
    ],
  );
  assertEquals(declaredInputsOf(null), []);
});

Deno.test("an input named like the handoff starts from the handoff", () => {
  const declared = declaredInputsOf({
    inputs: {
      handoffSummary: { type: "string", required: true },
      topic: { type: "string", required: true },
    },
  });
  assertEquals(defaultInputs(declared), {
    handoffSummary: { kind: "handoff" },
  });
  assertEquals(
    defaultInputs(declared, { handoffSummary: { kind: "fixed", value: "x" } }),
    { handoffSummary: { kind: "fixed", value: "x" } },
  );
});

Deno.test("a new version drops inputs it no longer has", () => {
  const declared = [{ name: "a", type: "string", required: false }];
  assertEquals(
    carriedInputs({ a: { kind: "handoff" }, b: { kind: "handoff" } }, declared),
    { inputs: { a: { kind: "handoff" } }, dropped: true },
  );
  assertEquals(
    carriedInputs({ a: { kind: "handoff" } }, declared).dropped,
    false,
  );
});

Deno.test("required inputs with no source are reported", () => {
  const declared = [
    { name: "a", type: "string", required: true },
    { name: "b", type: "string", required: true },
    { name: "c", type: "string", required: false },
  ];
  assertEquals(
    unsetInputs(
      { workflow: "w", inputs: { a: { kind: "handoff" } } },
      declared,
    ),
    ["b"],
  );
});

Deno.test("fixed text takes the type of the input", () => {
  assertEquals(fixedValueOf("3", "integer"), 3);
  assertEquals(fixedValueOf("x", "integer"), "x");
  assertEquals(fixedValueOf("true", "boolean"), true);
  assertEquals(fixedValueOf("true", "string"), "true");
});

Deno.test("filling a seat swaps what fills it and keeps the rest", () => {
  const seat = {
    id: "helper",
    name: "Helper",
    uses: "agent.freeform",
    agentVersionId: "agent-1",
    role: "Writer",
    handsTo: ["done"],
  };
  const workflow = fillSeat(seat, {
    kind: "workflow",
    call: { workflow: VERSION, inputs: {} },
  });
  assertEquals(workflow, {
    id: "helper",
    name: "Helper",
    handsTo: ["done"],
    call: { workflow: VERSION },
  });
  assertEquals(fillSeat(workflow, { kind: "person", role: "Editor" }), {
    id: "helper",
    name: "Helper",
    handsTo: ["done"],
    uses: "human.approval",
    role: "Editor",
  });
  assertEquals(
    fillSeat(workflow, { kind: "agent", agentVersionId: "agent-2" }),
    {
      id: "helper",
      name: "Helper",
      handsTo: ["done"],
      uses: "agent.freeform",
      agentVersionId: "agent-2",
    },
  );
});

Deno.test("a seat wrapped in a step is filled inside the wrapper", () => {
  const seat = {
    step: { id: "helper", uses: "agent.freeform" },
    handsTo: ["done"],
  };
  assertEquals(
    fillSeat(seat, { kind: "person", role: "Editor" }),
    {
      step: { id: "helper", uses: "human.approval", role: "Editor" },
      handsTo: ["done"],
    },
  );
});

Deno.test("a problem path names the seat field it belongs to", () => {
  assertEquals(seatProblemAt("steps/0/route/seats/1/call/workflow"), {
    field: "workflow",
  });
  assertEquals(seatProblemAt("steps/0/route/seats/1/call/with/topic"), {
    field: "input",
    input: "topic",
  });
  assertEquals(seatProblemAt("steps/0/route/seats/1/call"), { field: "seat" });
  assertEquals(seatProblemAt("steps/0/route/seats/1"), { field: "seat" });
  assertEquals(seatProblemAt("steps/0"), null);
});

const definition = {
  steps: [{
    id: "team",
    route: {
      entry: "writer",
      exits: ["done"],
      seats: [
        { id: "writer", uses: "agent.freeform", handsTo: ["helper"] },
        { id: "helper", uses: "agent.freeform", handsTo: ["done"] },
      ],
    },
  }],
};

Deno.test("a seat edit fills the seat inside the route and nothing else", () => {
  const path = treeOf(definition).nodes[0].kind === "group"
    ? (treeOf(definition).nodes[0] as { route: { path: (string | number)[] } })
      .route.path
    : [];
  const state = editorReducer(editorStateOf([]), {
    kind: "seat",
    path,
    seat: "helper",
    fill: { kind: "workflow", call: { workflow: VERSION, inputs: {} } },
  });
  const edited = applyEdits(definition, state.edits) as typeof definition;
  assertEquals(
    edited.steps[0].route.seats[0],
    definition.steps[0].route.seats[0],
  );
  assertEquals(edited.steps[0].route.seats[1], {
    id: "helper",
    handsTo: ["done"],
    call: { workflow: VERSION },
  });
  assertEquals(definition.steps[0].route.seats[1].uses, "agent.freeform");
  assertEquals(state.past.length, 1);
});

Deno.test("the same seat edit twice leaves one undo step", () => {
  const fill = { kind: "person", role: "Editor" } as const;
  const once = editorReducer(editorStateOf([]), {
    kind: "seat",
    path: ["steps", 0],
    seat: "helper",
    fill,
  });
  const twice = editorReducer(once, {
    kind: "seat",
    path: ["steps", 0],
    seat: "helper",
    fill,
  });
  assertEquals(twice, once);
});
