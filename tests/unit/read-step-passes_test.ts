import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { stepPassesOf } from "../../apps/server/src/modules/workflow-adapter/step-passes.ts";

const action = (id: string) => ({
  kind: "action",
  id,
  action: "agent.freeform",
  timeoutMs: 1000,
  retry: { maxAttempts: 1, backoffMs: 0, on: [] },
});

const frozen = {
  runtime: {
    document: {
      steps: [
        {
          kind: "forEach",
          id: "files",
          max: 5,
          steps: [{
            kind: "repeat",
            id: "fixes",
            max: 3,
            seed: { form: "sequence", steps: [action("draft")] },
            steps: [action("repair")],
          }],
        },
        {
          kind: "route",
          id: "team",
          maxHops: 2,
          exits: ["done"],
          seats: [{ step: action("writer") }],
        },
        action("publish"),
      ],
    },
  },
};

test("a step key reads back as the loops the frozen plan puts it in", () => {
  const passes = stepPassesOf(frozen);
  assertEquals(passes("files@2.fixes@3.repair"), [
    { loop: "forEach", pass: 2, max: 5 },
    { loop: "repeat", pass: 3, max: 3 },
  ]);
  assertEquals(passes("files@4.fixes@0.draft"), [
    { loop: "forEach", pass: 4, max: 5 },
  ]);
  assertEquals(passes("team@3.writer"), [{ loop: "route", pass: 3, max: 4 }]);
});

test("the turn a step was sent to decide on says so, whichever turn that is", () => {
  const passes = stepPassesOf(frozen, {
    deciding: new Set(["team@2.writer", "files@2.fixes@3.repair"]),
  });
  assertEquals(passes("team@2.writer"), [
    { loop: "route", pass: 2, max: 4, deciding: true },
  ]);
  assertEquals(passes("team@1.writer"), [{ loop: "route", pass: 1, max: 4 }]);
  assertEquals(passes("files@2.fixes@3.repair"), [
    { loop: "forEach", pass: 2, max: 5 },
    { loop: "repeat", pass: 3, max: 3 },
  ]);
});

test("a turn the gates sent the work to names what it was heading for", () => {
  const passes = stepPassesOf(frozen, {
    deciding: new Set(["team@3.writer"]),
    gatedFor: new Map([["team@2.writer", "done"], ["team@3.writer", "done"]]),
  });
  assertEquals(passes("team@2.writer"), [
    { loop: "route", pass: 2, max: 4, gatedFor: "done", gatedForExit: true },
  ]);
  assertEquals(passes("team@3.writer"), [
    {
      loop: "route",
      pass: 3,
      max: 4,
      deciding: true,
      gatedFor: "done",
      gatedForExit: true,
    },
  ]);
  assertEquals(
    stepPassesOf(frozen, {
      gatedFor: new Map([["team@2.writer", "reviewer"]]),
    })("team@2.writer"),
    [{ loop: "route", pass: 2, max: 4, gatedFor: "reviewer" }],
  );
  assertEquals(passes("team@1.writer"), [{ loop: "route", pass: 1, max: 4 }]);
});

test("a key outside every loop, or one the plan cannot place, has no passes", () => {
  assertEquals(stepPassesOf(frozen)("publish"), []);
  assertEquals(stepPassesOf(frozen)(null), []);
  assertEquals(stepPassesOf(frozen)("gone@1.writer"), []);
  assertEquals(stepPassesOf({})("team@1.writer"), []);
  assertEquals(stepPassesOf(null)("team@1.writer"), []);
});

test("a loop over plan phases names every step of a time round with the phase it builds (#429)", () => {
  const retries = { number: 2, total: 4, title: "Show retries" };
  const passes = stepPassesOf(frozen, {
    builtPhases: new Map([["files@2.fixes@0.draft", retries]]),
  });
  assertEquals(passes("files@2.fixes@3.repair"), [
    { loop: "forEach", pass: 2, max: 5, phase: retries },
    { loop: "repeat", pass: 3, max: 3 },
  ]);
  assertEquals(passes("files@1.fixes@0.draft"), [
    { loop: "forEach", pass: 1, max: 5 },
  ]);
});

test("a team turn says what stands behind it when the seat has stopped before", () => {
  const passes = stepPassesOf(frozen, {
    stuck: new Map([
      ["team@2.writer", { extraTurn: true as const, ifStuck: "fail" as const }],
      ["team@3.writer", { stuckSeat: "writer" }],
    ]),
  });
  assertEquals(passes("team@2.writer"), [
    { loop: "route", pass: 2, max: 4, extraTurn: true, ifStuck: "fail" },
  ]);
  assertEquals(passes("team@3.writer"), [
    { loop: "route", pass: 3, max: 4, stuckSeat: "writer" },
  ]);
});
