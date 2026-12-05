import { assert, assertEquals } from "@std/assert";
import {
  CURRENT_INTERPRETER_REVISION,
  INTERPRETER_REVISIONS,
  type JsonValue,
  nextStepWithRouteGates,
  nextStepWithStuckSeats,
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
import { HumanApprovalInputSchema } from "../../packages/contracts/src/human-approval.ts";
import {
  approvalRouteOf,
  personSeatStepInput,
} from "../../apps/server/src/modules/work/person-seat.ts";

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
    maxHops: 6,
    exits: ["done"],
    seats: [
      seat("writer", ["reviewer"]),
      seat("reviewer", ["writer", "done"]),
      seat("lead", ["done"]),
    ],
    ...body,
  },
});

const stopped = (stuck: "turns" | "missing" = "turns"): StepRecord => ({
  status: "failed",
  stuck,
});

const handed = (to: string): StepRecord =>
  completed({ handoff: { to, summary: `to ${to}` } });

const scripted =
  (records: StepRecord[]) =>
  (_step: Dispatch, trace: readonly string[]): StepRecord =>
    records[trace.length - 1] ?? completed({});

const routeOf = (step: Dispatch) =>
  (step.kind === "action"
    ? (step.input as Record<string, JsonValue>).route
    : null) as Record<string, JsonValue>;

const seatsOf = (trace: readonly string[]) =>
  trace.map((key) => key.split(".")[1]);

Deno.test("revision 9 is the current interpreter", () => {
  assertEquals(CURRENT_INTERPRETER_REVISION, "9");
  assert(INTERPRETER_REVISIONS["9"] === nextStepWithStuckSeats);
});

Deno.test("a seat that stops without handing on gets one more turn and is told why", async () => {
  const run = drive(
    await compiled([team(), noop("after")]),
    scripted([stopped("missing"), handed("reviewer"), handed("done")]),
    {},
    nextStepWithStuckSeats,
  );
  assertEquals(seatsOf(run.trace.slice(0, -1)), [
    "writer",
    "writer",
    "reviewer",
  ]);
  assertEquals(routeOf(run.dispatched[0]!).ifStuck, "extra_turn");
  assertEquals(routeOf(run.dispatched[1]!), {
    seat: "writer",
    handsTo: ["reviewer", "escalate"],
    ifStuck: "escalate",
    escalation: "lead",
    extraTurnAfter: "missing",
  });
  assertEquals(routeOf(run.dispatched[2]!).ifStuck, "extra_turn");
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("a seat that stops twice is stuck and the escalation seat decides how the run ends", async () => {
  const run = drive(
    await compiled([team()]),
    scripted([stopped(), stopped(), handed("done")]),
    {},
    nextStepWithStuckSeats,
  );
  assertEquals(seatsOf(run.trace), ["writer", "writer", "lead"]);
  assertEquals(routeOf(run.dispatched[2]!), {
    seat: "lead",
    handsTo: ["done"],
    deciding: true,
    ifStuck: "extra_turn",
    stuckSeat: "writer",
  });
  assertEquals(run.next, { kind: "finished" });
});

const personSeat = (id: string, handsTo: string[]): Step => ({
  id,
  uses: "human.approval",
  with: { prompt: "Take your turn." },
  handsTo,
});

const inputOf = (step: Dispatch) => {
  assert(step.kind === "action");
  return HumanApprovalInputSchema.parse(step.input);
};

Deno.test("a person escalation seat is told which seat got stuck and sees its last visit", async () => {
  const run = drive(
    await compiled([team({
      seats: [
        seat("writer", ["reviewer"]),
        seat("reviewer", ["writer", "done"]),
        personSeat("lead", ["done"]),
      ],
    })]),
    scripted([
      handed("reviewer"),
      handed("writer"),
      stopped(),
      stopped(),
      handed("done"),
    ]),
    {},
    nextStepWithStuckSeats,
  );
  const deciding = run.dispatched[4]!;
  assertEquals(inputOf(deciding).route, {
    seat: "lead",
    handsTo: ["done"],
    deciding: true,
    stuckSeat: "writer",
    fromSeat: "writer",
  });
  const read = approvalRouteOf(
    deciding.key,
    personSeatStepInput(deciding.key, inputOf(deciding).route!, {}),
    null,
  );
  assertEquals(read?.fromSeatStuck, true);
  assertEquals(read?.fromSeatTitle, "Writer");
  assertEquals(read?.fromSummary, null);
  assertEquals(read?.fromStepKey, run.dispatched[3]!.key);
});

Deno.test("a person seat in a team gets no stuck rule on its own turn", async () => {
  const run = drive(
    await compiled([team({
      entry: "lead",
      seats: [personSeat("lead", ["writer"]), seat("writer", ["done"])],
    })]),
    scripted([handed("writer"), handed("done")]),
    {},
    nextStepWithStuckSeats,
  );
  const first = inputOf(run.dispatched[0]!).route!;
  assertEquals(first, { seat: "lead", handsTo: ["writer"] });
  assertEquals(
    approvalRouteOf(
      run.dispatched[0]!.key,
      personSeatStepInput(run.dispatched[0]!.key, first, {}),
      null,
    )?.fromSeatStuck,
    undefined,
  );
});

Deno.test("a deciding seat that stops twice fails the run", async () => {
  const run = drive(
    await compiled([team(), noop("after")]),
    scripted([stopped(), stopped(), stopped(), stopped()]),
    {},
    nextStepWithStuckSeats,
  );
  assertEquals(seatsOf(run.trace), ["writer", "writer", "lead", "lead"]);
  assertEquals(routeOf(run.dispatched[3]!).ifStuck, "fail");
  assertEquals(routeOf(run.dispatched[3]!).stuckSeat, "writer");
  assertEquals(run.next.kind, "halted");
});

Deno.test("an escalation seat stuck on its own turn fails the run", async () => {
  const run = drive(
    await compiled([team({
      entry: "lead",
      seats: [seat("lead", ["writer", "done"]), seat("writer", ["done"])],
    })]),
    scripted([stopped(), stopped()]),
    {},
    nextStepWithStuckSeats,
  );
  assertEquals(seatsOf(run.trace), ["lead", "lead"]);
  assertEquals(routeOf(run.dispatched[1]!).ifStuck, "fail");
  assertEquals(run.next.kind, "halted");
});

Deno.test("an extra turn does not use up one of the team's handoffs", async () => {
  const run = drive(
    await compiled([team({ maxHops: 2 })]),
    scripted([stopped(), handed("reviewer"), handed("writer"), handed("done")]),
    {},
    nextStepWithStuckSeats,
  );
  assertEquals(seatsOf(run.trace), ["writer", "writer", "reviewer", "lead"]);
  assertEquals(routeOf(run.dispatched[3]!).deciding, true);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("a failed turn with no stuck cause still fails the run at once", async () => {
  const run = drive(
    await compiled([team()]),
    scripted([{ status: "failed" }]),
    {},
    nextStepWithStuckSeats,
  );
  assertEquals(seatsOf(run.trace), ["writer"]);
  assertEquals(run.next.kind, "halted");
});

Deno.test("revision 8 fails the run on the first stopped turn, as it did before", async () => {
  const run = drive(
    await compiled([team()]),
    scripted([stopped()]),
    {},
    nextStepWithRouteGates,
  );
  assertEquals(seatsOf(run.trace), ["writer"]);
  assertEquals(routeOf(run.dispatched[0]!).ifStuck, undefined);
  assertEquals(run.next.kind, "halted");
});
