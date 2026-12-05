import { assertEquals } from "@std/assert";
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
  handsTo: ["writer", "done", "escalate"],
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
      { name: "escalate", title: "Escalate", exit: false },
      { name: "done", title: "Done", exit: true },
    ],
    handoff: null,
    deciders: [],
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
