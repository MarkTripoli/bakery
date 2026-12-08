import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  CURRENT_INTERPRETER_REVISION,
  INTERPRETER_REVISIONS,
  type JsonValue,
  nextStepWithRoutePingPong,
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

const revisionSeven = INTERPRETER_REVISIONS["7"]!;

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

test("revision 7 is kept beside the current interpreter", () => {
  assertEquals(CURRENT_INTERPRETER_REVISION, "9");
  assert(revisionSeven === nextStepWithRoutePingPong);
});

test("revision 7 lets two seats pass the work three times, then has the escalation seat decide", async () => {
  const document = await compiled([team(), noop("after")]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "reviewer", "writer", "done"]),
    {},
    revisionSeven,
  );
  assertEquals(run.trace.slice(-1), ["after"]);
  assertEquals(seatsOf(run.trace.slice(0, -1)), [
    "writer",
    "reviewer",
    "writer",
    "reviewer",
    "lead",
  ]);
  assertEquals(inputOf(run.dispatched[4]!), {
    route: {
      seat: "lead",
      handsTo: ["done"],
      deciding: true,
      pingPongWith: "writer",
      fromSeat: "reviewer",
      fromSummary: "to writer",
    },
  });
  assertEquals(run.next, { kind: "finished" });
});

test("revision 7 counts each pair of seats on its own", async () => {
  const document = await compiled([team()]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "tester", "writer", "reviewer", "done"]),
    {},
    revisionSeven,
  );
  assertEquals(seatsOf(run.trace), [
    "writer",
    "reviewer",
    "writer",
    "tester",
    "writer",
    "reviewer",
  ]);
  assertEquals(run.next, { kind: "finished" });
});

test("revision 7 uses the route's own maxPingPong", async () => {
  const document = await compiled([team({ maxPingPong: 1 })]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "done"]),
    {},
    revisionSeven,
  );
  assertEquals(seatsOf(run.trace), ["writer", "reviewer", "lead"]);
  assertEquals(run.next, { kind: "finished" });
});

test("revision 7 counts an escalation between the same two seats", async () => {
  const document = await compiled([team({ maxPingPong: 1 })]);
  const run = drive(
    document,
    scripted(["escalate", "done"]),
    {},
    revisionSeven,
  );
  assertEquals(seatsOf(run.trace), ["writer", "lead"]);
});

test("revision 6 keeps passing the work between two seats up to the handoff limit", async () => {
  const document = await compiled([team({ maxPingPong: 1 })]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "reviewer", "writer", "reviewer", "done"]),
    {},
    INTERPRETER_REVISIONS["6"]!,
  );
  assertEquals(seatsOf(run.trace), [
    "writer",
    "reviewer",
    "writer",
    "reviewer",
    "writer",
    "reviewer",
  ]);
  assertEquals(run.next, { kind: "finished" });
});
