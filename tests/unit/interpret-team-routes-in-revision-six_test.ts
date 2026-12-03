import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  INTERPRETER_REVISIONS,
  type JsonValue,
  type StepRecord,
  WorkflowInterpreterError,
} from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import {
  compiled,
  completed,
  type Dispatch,
  drive,
  noop,
  type Step,
} from "../helpers/workflow-interpreter.ts";

const revisionSix = INTERPRETER_REVISIONS["6"]!;

const seat = (id: string, handsTo: string[]): Step => ({
  id,
  uses: "workflow.noop",
  handsTo,
});

const team = (maxHops = 4, escalation = "lead"): Step => ({
  id: "team",
  route: {
    entry: "writer",
    escalation,
    maxHops,
    exits: ["done", "dropped"],
    seats: [
      seat("writer", ["reviewer"]),
      seat("reviewer", ["writer", "done"]),
      seat("lead", ["writer", "dropped"]),
    ],
  },
});

const handoff = (to: string, summary = `to ${to}`): StepRecord =>
  completed({ handoff: { to, summary } });

const scripted =
  (targets: string[]) => (_step: Dispatch, trace: readonly string[]) =>
    handoff(targets[trace.length - 1]!);

const inputOf = (step: Dispatch): JsonValue =>
  step.kind === "action" ? step.input : null;

Deno.test("revision 6 walks a route from the entry seat to an exit", async () => {
  const document = await compiled([team()]);
  const run = drive(document, scripted(["reviewer", "done"]), {}, revisionSix);
  assertEquals(run.trace, ["team@1.writer", "team@2.reviewer"]);
  assertEquals(run.dispatched.map((step) => step.iterationPath), [[1], [2]]);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 6 follows a send-back to an earlier seat", async () => {
  const document = await compiled([team()]);
  const run = drive(
    document,
    scripted(["reviewer", "writer", "reviewer", "done"]),
    {},
    revisionSix,
  );
  assertEquals(run.trace, [
    "team@1.writer",
    "team@2.reviewer",
    "team@3.writer",
    "team@4.reviewer",
  ]);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 6 sends an escalation to the escalation seat", async () => {
  const document = await compiled([team(4)]);
  const run = drive(
    document,
    scripted(["reviewer", "escalate", "dropped"]),
    {},
    revisionSix,
  );
  assertEquals(run.trace, ["team@1.writer", "team@2.reviewer", "team@3.lead"]);
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 6 has the escalation seat pick an exit once the handoffs are used up", async () => {
  const document = await compiled([team(3), noop("after")]);
  const run = drive(
    document,
    (_step, trace) =>
      trace.length === 5 ? completed({}) : handoff(
        ["reviewer", "writer", "reviewer", "dropped"][
          trace.length - 1
        ]!,
      ),
    {},
    revisionSix,
  );
  assertEquals(run.trace, [
    "team@1.writer",
    "team@2.reviewer",
    "team@3.writer",
    "team@4.lead",
    "after",
  ]);
  assertEquals(inputOf(run.dispatched[3]!), {
    route: {
      seat: "lead",
      handsTo: ["done", "dropped"],
      deciding: true,
      fromSeat: "writer",
      fromSummary: "to reviewer",
    },
  });
  assertEquals(run.next, { kind: "finished" });
});

Deno.test("revision 6 refuses a deciding visit that hands the work to another seat", async () => {
  const document = await compiled([team(1)]);
  for (const target of ["writer", "escalate"]) {
    const error = assertThrows(() =>
      drive(document, scripted(["reviewer", target]), {}, revisionSix)
    );
    assert(error instanceof WorkflowInterpreterError);
    assertEquals(error.code, "route_handoff_invalid");
  }
});

Deno.test("revision 6 halts a route on a visit that does not complete", async () => {
  const document = await compiled([team(), noop("after")]);
  for (
    const status of ["failed", "canceled", "timed_out", "needs_human"] as const
  ) {
    const run = drive(
      document,
      (step) =>
        step.key === "team@2.reviewer"
          ? { status } as StepRecord
          : handoff("reviewer"),
      {},
      revisionSix,
    );
    assertEquals(run.trace, ["team@1.writer", "team@2.reviewer"]);
    assert(run.next.kind === "halted", status);
  }
});

Deno.test("revision 6 refuses a handoff off the seat's declared paths or missing", async () => {
  const document = await compiled([team()]);
  for (
    const record of [
      handoff("done"),
      handoff("lead"),
      completed({}),
      completed({ handoff: { to: "reviewer", summary: "" } }),
    ]
  ) {
    const error = assertThrows(() =>
      drive(document, () => record, {}, revisionSix)
    );
    assert(error instanceof WorkflowInterpreterError);
    assertEquals(error.code, "route_handoff_invalid");
  }
});

Deno.test("revision 6 tells each visit its seat, where it may hand the work and what the last seat said", async () => {
  const document = await compiled([team()]);
  const run = drive(document, scripted(["reviewer", "done"]), {}, revisionSix);
  assertEquals(run.dispatched.map(inputOf), [
    { route: { seat: "writer", handsTo: ["reviewer", "escalate"] } },
    {
      route: {
        seat: "reviewer",
        handsTo: ["done", "writer", "escalate"],
        fromSeat: "writer",
        fromSummary: "to reviewer",
      },
    },
  ]);
});

Deno.test("revision 6 gives every seat visit a second attempt and keeps a larger retry", async () => {
  const document = await compiled([{
    id: "team",
    route: {
      entry: "writer",
      maxHops: 2,
      exits: ["done"],
      seats: [
        seat("writer", ["reviewer"]),
        {
          ...seat("reviewer", ["done"]),
          uses: "delivery.health",
          with: { deploymentId: "00000000-0000-4000-8000-0000000000d1" },
          retry: { maxAttempts: 3 },
        },
      ],
    },
  }]);
  const run = drive(document, scripted(["reviewer", "done"]), {}, revisionSix);
  assertEquals(
    run.dispatched.map((step) =>
      step.kind === "action" ? step.retry.maxAttempts : null
    ),
    [2, 3],
  );
});

Deno.test("revision 6 lets a later step read the route's exit, hops and summary", async () => {
  const document = await compiled([
    team(),
    noop("report", {
      with: {
        exit: "$step.team.exit",
        hops: "$step.team.hops",
        summary: "$step.team.summary",
      },
    }),
  ]);
  const run = drive(
    document,
    (step, trace) =>
      step.id === "report" ? completed() : handoff(
        ["reviewer", "done"][trace.length - 1]!,
        `hop ${trace.length}`,
      ),
    {},
    revisionSix,
  );
  assertEquals(run.trace, ["team@1.writer", "team@2.reviewer", "report"]);
  assertEquals(inputOf(run.dispatched[2]!), {
    exit: "done",
    hops: 2,
    summary: "hop 2",
  });
});

Deno.test("revisions before 6 refuse a route rather than run it differently", async () => {
  const document = await compiled([team()]);
  for (const name of ["1", "2", "3", "4", "5"]) {
    const error = assertThrows(() =>
      drive(
        document,
        scripted(["reviewer", "done"]),
        {},
        INTERPRETER_REVISIONS[name]!,
      )
    );
    assert(error instanceof WorkflowInterpreterError);
    assertEquals(error.code, "route_unsupported");
  }
});

Deno.test("a route visits seats in the order its factory-modes lowering does", async () => {
  const lowering = await compiled([
    {
      id: "team",
      repeat: {
        max: 4,
        seed: { currentCandidate: { next: "writer" } },
        until: '$repeat.currentCandidate.next == "done"',
        steps: [{
          id: "visit",
          branch: {
            when: '$repeat.currentCandidate.next == "writer"',
            then: [noop("writer")],
            else: [noop("reviewer")],
            outputs: {
              to: {
                then: "$step.team.visit.writer.handoff.to",
                else: "$step.team.visit.reviewer.handoff.to",
              },
            },
          },
        }],
        outputs: { currentCandidate: { next: "$step.team.visit.to" } },
      },
    },
  ]);
  const route = await compiled([{
    id: "team",
    route: {
      entry: "writer",
      maxHops: 4,
      exits: ["done"],
      seats: [
        seat("writer", ["reviewer"]),
        seat("reviewer", ["writer", "done"]),
      ],
    },
  }]);
  const targets = ["reviewer", "writer", "reviewer", "done"];
  const lowered = drive(lowering, scripted(targets), {}, revisionSix);
  const routed = drive(route, scripted(targets), {}, revisionSix);
  assertEquals(
    routed.dispatched.map((step) => step.id),
    lowered.dispatched.map((step) => step.id),
  );
  assertEquals(routed.dispatched.map((step) => step.id), [
    "writer",
    "reviewer",
    "writer",
    "reviewer",
  ]);
  assertEquals(routed.next, lowered.next);
});
