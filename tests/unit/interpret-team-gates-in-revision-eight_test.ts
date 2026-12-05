import { assert, assertEquals } from "@std/assert";
import {
  CURRENT_INTERPRETER_REVISION,
  INTERPRETER_REVISIONS,
  type JsonValue,
  nextStepWithRouteGates,
  type StepRecord,
} from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import {
  compiled,
  completed,
  type Dispatch,
  drive,
  noop,
  type Step,
} from "../helpers/workflow-interpreter.ts";

const revisionEight = INTERPRETER_REVISIONS["8"]!;

const seat = (id: string, handsTo: string[]): Step => ({
  id,
  uses: "workflow.noop",
  handsTo,
});

const team = (body: Record<string, unknown> = {}): Step => ({
  id: "team",
  route: {
    entry: "writer",
    escalation: "lead",
    maxHops: 12,
    exits: ["done"],
    seats: [
      seat("writer", ["reviewer", "tester"]),
      seat("reviewer", ["writer", "done"]),
      seat("tester", ["writer", "done"]),
      seat("lead", ["done"]),
    ],
    ...body,
  },
});

const scripted =
  (targets: string[]) =>
  (_step: Dispatch, trace: readonly string[]): StepRecord => {
    const to = targets[trace.length - 1];
    return to === undefined
      ? completed({})
      : completed({ handoff: { to, summary: `to ${to}` } });
  };

const inputOf = (step: Dispatch): JsonValue =>
  step.kind === "action" ? step.input : null;

const seatsOf = (trace: readonly string[]) =>
  trace.map((key) => key.split(".")[1]);

const gates = (...pairs: [string, string[]][]) => ({
  gates: pairs.map(([to, after]) => ({ to, after })),
});

Deno.test("revision 8 is kept beside the current interpreter", () => {
  assertEquals(CURRENT_INTERPRETER_REVISION, "9");
  assert(revisionEight === nextStepWithRouteGates);
});

Deno.test("revision 8 sends work bound for a gated exit to the seat still owed a turn", async () => {
  const document = await compiled([
    team(gates(["done", ["tester", "reviewer"]])),
    noop("after"),
  ]);
  const run = drive(
    document,
    scripted(["reviewer", "done", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace.slice(0, -1)), [
    "writer",
    "reviewer",
    "tester",
  ]);
  assertEquals(run.trace.slice(-1), ["after"]);
  assertEquals(inputOf(run.dispatched[2]!), {
    route: {
      seat: "tester",
      handsTo: ["done", "writer", "escalate"],
      gatedFor: "done",
      fromSeat: "reviewer",
      fromSummary: "to done",
    },
  });
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 8 sends work to the first owed seat in the order the gate lists them", async () => {
  const document = await compiled([
    team(gates(["done", ["tester", "reviewer"]])),
  ]);
  const run = drive(
    document,
    scripted(["tester", "done", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace), ["writer", "tester", "reviewer"]);
  assertEquals(inputOf(run.dispatched[2]!), {
    route: {
      seat: "reviewer",
      handsTo: ["done", "writer", "escalate"],
      gatedFor: "done",
      fromSeat: "tester",
      fromSummary: "to done",
    },
  });
});

Deno.test("revision 8 gates a seat the same way as an exit", async () => {
  const document = await compiled([
    team(gates(["reviewer", ["tester"]])),
  ]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "reviewer", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace), ["writer", "tester", "writer", "reviewer"]);
  assertEquals(inputOf(run.dispatched[1]!), {
    route: {
      seat: "tester",
      handsTo: ["done", "writer", "escalate"],
      gatedFor: "reviewer",
      fromSeat: "writer",
      fromSummary: "to reviewer",
    },
  });
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 8 counts the seat that tries the gated handoff as having had its turn", async () => {
  const document = await compiled([
    team(gates(["done", ["reviewer"]])),
  ]);
  const run = drive(
    document,
    scripted(["reviewer", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace), ["writer", "reviewer"]);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 8 leaves the deciding visit ungated", async () => {
  const document = await compiled([
    team({ maxHops: 1, ...gates(["done", ["tester"]]) }),
  ]);
  const run = drive(
    document,
    scripted(["reviewer", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace), ["writer", "lead"]);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 8 counts a redirected handoff towards ping-pong", async () => {
  const document = await compiled([
    team({ maxPingPong: 1, ...gates(["reviewer", ["tester"]]) }),
  ]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace), ["writer", "tester", "lead"]);
  assertEquals(
    (inputOf(run.dispatched[2]!) as { route: { pingPongWith?: string } }).route
      .pingPongWith,
    "writer",
  );
});

Deno.test("revision 7 ignores gates", async () => {
  const document = await compiled([
    team(gates(["done", ["tester"]])),
  ]);
  const run = drive(
    document,
    scripted(["reviewer", "done"]),
    {},
    INTERPRETER_REVISIONS["7"]!,
  );
  assertEquals(seatsOf(run.trace), ["writer", "reviewer"]);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 8 follows a chain of gates to the first seat whose own gate is open", async () => {
  const document = await compiled([
    team({
      seats: [
        seat("writer", ["done", "reviewer", "tester"]),
        seat("reviewer", ["done"]),
        seat("tester", ["done"]),
        seat("lead", ["done"]),
      ],
      ...gates(["done", ["reviewer"]], ["reviewer", ["tester"]]),
    }),
    noop("after"),
  ]);
  const run = drive(
    document,
    scripted(["done", "done", "done"]),
    {},
    revisionEight,
  );
  assertEquals(seatsOf(run.trace.slice(0, -1)), [
    "writer",
    "tester",
    "reviewer",
  ]);
  assertEquals(inputOf(run.dispatched[1]!), {
    route: {
      seat: "tester",
      handsTo: ["done", "escalate"],
      gatedFor: "done",
      fromSeat: "writer",
      fromSummary: "to done",
    },
  });
  assertEquals(run.trace.slice(-1), ["after"]);
});
