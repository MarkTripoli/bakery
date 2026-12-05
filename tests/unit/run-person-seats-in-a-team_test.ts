import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  INTERPRETER_REVISIONS,
  type StepRecord,
  WorkflowInterpreterError,
} from "../../packages/contracts/src/workflow-interpreter/mod.ts";
import {
  compiled,
  completed,
  type Dispatch,
  drive,
} from "../helpers/workflow-interpreter.ts";
import {
  HumanApprovalInputSchema,
  refuseApprovalHandoff,
  seatTitle,
} from "../../packages/contracts/src/human-approval.ts";
import {
  approvalRouteOf,
  personSeatStepInput,
  previousVisitKey,
} from "../../apps/server/src/modules/work/person-seat.ts";

const visit = {
  seat: "reviewer",
  handsTo: ["writer", "done"],
  fromSeat: "writer",
  fromSummary: "Draft is in drafts/plan.md.",
};

const snapshot = {
  runtime: {
    document: {
      steps: [{ kind: "route", id: "team", exits: ["done", "dropped"] }],
    },
  },
};

Deno.test("a human.approval input carries the team visit it answers", () => {
  const parsed = HumanApprovalInputSchema.safeParse({
    prompt: "Review the draft.",
    route: visit,
  });
  assertEquals(parsed.success, true);
  assertEquals(
    HumanApprovalInputSchema.safeParse({
      prompt: "Review the draft.",
      route: { ...visit, handsTo: [] },
    }).success,
    false,
  );
});

Deno.test("approve on a person seat must hand the work to an allowed target", () => {
  const handoff = { to: "done", summary: "Looks right." };
  assertEquals(refuseApprovalHandoff(visit, "approve", handoff), null);
  assertEquals(
    refuseApprovalHandoff(visit, "approve", undefined),
    "handoff_required",
  );
  assertEquals(
    refuseApprovalHandoff(visit, "approve", { to: "done", summary: "  " }),
    "handoff_required",
  );
  assertEquals(
    refuseApprovalHandoff(visit, "approve", { to: "qa", summary: "Go." }),
    "handoff_target_invalid",
  );
});

Deno.test("request changes and reject end the run and take no handoff", () => {
  assertEquals(refuseApprovalHandoff(visit, "reject", undefined), null);
  assertEquals(
    refuseApprovalHandoff(visit, "request_changes", undefined),
    null,
  );
  assertEquals(
    refuseApprovalHandoff(visit, "reject", { to: "done", summary: "No." }),
    "handoff_unexpected",
  );
});

Deno.test("an approval outside a team refuses a handoff", () => {
  assertEquals(refuseApprovalHandoff(null, "approve", undefined), null);
  assertEquals(
    refuseApprovalHandoff(null, "approve", { to: "done", summary: "x" }),
    "handoff_unexpected",
  );
});

Deno.test("a seat reads by its plain name", () => {
  assertEquals(seatTitle("writer"), "Writer");
  assertEquals(seatTitle("code_reviewer"), "Code reviewer");
  assertEquals(seatTitle("qa-lead"), "Qa lead");
});

Deno.test("the wait step stores the visit and which targets end the team", () => {
  assertEquals(personSeatStepInput("team@2.reviewer", visit, snapshot), {
    route: visit,
    exits: ["done"],
  });
  assertEquals(personSeatStepInput("team@2.reviewer", visit, null).exits, []);
});

Deno.test("the previous visit is one hop back at the seat that handed over", () => {
  assertEquals(previousVisitKey("team@3.reviewer", "writer"), "team@2.writer");
  assertEquals(
    previousVisitKey("outer@1.team@2.reviewer", "writer"),
    "outer@1.team@1.writer",
  );
  assertEquals(previousVisitKey("team@1.reviewer", undefined), null);
});

Deno.test("the approval read lists seats, then exits, with what came in", () => {
  const stored = personSeatStepInput("team@2.reviewer", visit, snapshot);
  assertEquals(approvalRouteOf("team@2.reviewer", stored, null), {
    seat: "reviewer",
    seatTitle: "Reviewer",
    deciding: false,
    fromSeat: "writer",
    fromSeatTitle: "Writer",
    fromSummary: "Draft is in drafts/plan.md.",
    fromStepKey: "team@1.writer",
    targets: [
      { name: "writer", title: "Writer", exit: false },
      { name: "done", title: "Done", exit: true },
    ],
    handoff: null,
    deciders: [],
    fromDocuments: [],
  });
  assertEquals(
    approvalRouteOf("team@2.reviewer", stored, { to: "done", summary: "Ok." })
      ?.handoff,
    { to: "done", summary: "Ok." },
  );
  const dana = {
    principalId: "00000000-0000-4000-8000-000000000070",
    displayName: "Dana Reyes",
  };
  assertEquals(
    approvalRouteOf("team@2.reviewer", stored, null, [dana])?.deciders,
    [dana],
  );
  assertEquals(
    approvalRouteOf("team@2.reviewer", stored, null, [{ displayName: "x" }])
      ?.deciders,
    [],
  );
});

Deno.test("an approval that is not a team turn has no route", () => {
  assertEquals(approvalRouteOf("ask", {}, null), undefined);
  assertEquals(approvalRouteOf(null, null, null), undefined);
});

Deno.test("a deciding first visit offers only exits and came from the task", () => {
  const deciding = { seat: "lead", handsTo: ["done"], deciding: true };
  const route = approvalRouteOf(
    "team@1.lead",
    personSeatStepInput("team@1.lead", deciding, snapshot),
    null,
  );
  assertEquals(route?.deciding, true);
  assertEquals(route?.fromSeat, null);
  assertEquals(route?.fromStepKey, null);
  assertEquals(route?.targets, [{ name: "done", title: "Done", exit: true }]);
});

const newestRevision = INTERPRETER_REVISIONS[
  String(Math.max(...Object.keys(INTERPRETER_REVISIONS).map(Number)))
]!;

const personTeam = {
  id: "team",
  route: {
    entry: "writer",
    maxHops: 4,
    exits: ["done"],
    seats: [
      { id: "writer", uses: "workflow.noop", handsTo: ["reviewer"] },
      {
        id: "reviewer",
        uses: "human.approval",
        with: { prompt: "Review the draft." },
        handsTo: ["writer", "done"],
      },
    ],
  },
};

const handTo =
  (targets: string[]) =>
  (_step: Dispatch, trace: readonly string[]): StepRecord =>
    completed({ handoff: { to: targets[trace.length - 1]!, summary: "Go." } });

Deno.test("a person's seat is offered its own targets and never escalate", async () => {
  const document = await compiled([personTeam]);
  const run = drive(document, handTo(["reviewer", "done"]), {}, newestRevision);
  const reviewer = run.dispatched[1]!;
  assert(reviewer.kind === "action");
  assertEquals(
    (reviewer.input as { route: { handsTo: string[] } }).route.handsTo,
    ["done", "writer"],
  );
  const writer = run.dispatched[0]!;
  assert(writer.kind === "action");
  assertEquals(
    (writer.input as { route: { handsTo: string[] } }).route.handsTo,
    ["reviewer", "escalate"],
  );
  const error = assertThrows(() =>
    drive(document, handTo(["reviewer", "escalate"]), {}, newestRevision)
  );
  assert(error instanceof WorkflowInterpreterError);
  assertEquals(error.code, "route_handoff_invalid");
});

Deno.test("the approval read lists what the previous seat saved, never on the first visit", () => {
  const saved = [{
    artifactId: "6f1e2d3c-4b5a-4968-8776-655443322110",
    versionId: "7f1e2d3c-4b5a-4968-8776-655443322110",
    name: "Export plan",
  }];
  const stored = personSeatStepInput("team@2.reviewer", visit, snapshot);
  assertEquals(
    approvalRouteOf("team@2.reviewer", stored, null, [], saved)?.fromDocuments,
    saved,
  );
  const first = personSeatStepInput(
    "team@1.reviewer",
    { seat: "reviewer", handsTo: ["writer", "done"] },
    snapshot,
  );
  assertEquals(
    approvalRouteOf("team@1.reviewer", first, null, [], saved)?.fromDocuments,
    [],
  );
});
