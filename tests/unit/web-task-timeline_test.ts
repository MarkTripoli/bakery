import { assertEquals } from "@std/assert";
import type { RunRequestResponse } from "../../apps/web/src/api/client.ts";
import { stepWords } from "../../apps/web/src/pages/task-requests/model.ts";
import {
  mergeByTime,
  runFileCheckLine,
  stepLabels,
  stepTimelineEvents,
  stepTitle,
  stuckTurnOf,
} from "../../apps/web/src/pages/task-timeline.ts";

// deno-lint-ignore no-explicit-any
const t = ((key: string) => key) as any;

const step = (id: string, over: Record<string, unknown> = {}) =>
  ({
    id,
    stepKey: "implement",
    status: "completed",
    createdAt: "2026-11-20T09:00:00.000Z",
    startedAt: "2026-11-20T09:01:00.000Z",
    finishedAt: "2026-11-20T09:02:00.000Z",
    error: null,
    ...over,
    // deno-lint-ignore no-explicit-any
  }) as any;

Deno.test("other rows sit among the steps by time and the steps keep their order", () => {
  const at = (id: string, time: string) => ({ id, time });
  const merged = mergeByTime(
    [at("first", "02"), at("second", "04"), at("waiting", "00")],
    [at("late", "05"), at("early", "01"), at("middle", "03")],
  );
  assertEquals(merged.map((row) => row.id), [
    "early",
    "first",
    "middle",
    "second",
    "waiting",
    "late",
  ]);
});

const spoken =
  ((key: string, values: Record<string, unknown> = {}) =>
    `${key}(${Object.values(values).join(",")})`) as typeof t;

Deno.test("a step of a plan phase says its phase before its round, and the row carries the phase title (#429)", () => {
  const phase = { number: 2, total: 4, title: "Show retries" };
  const repair = step("s1", {
    stepKey: "phases@2.fix@2.fix_the_review_findings",
    passes: [
      { loop: "forEach", pass: 2, max: 12, phase },
      { loop: "repeat", pass: 2, max: 2 },
    ],
  });
  assertEquals(
    stepTitle(spoken, repair),
    "tasks.run.step.round(tasks.run.step.phase(Fix the review findings,2,4),2)",
  );
  const [row] = stepTimelineEvents([repair], spoken, new Map());
  assertEquals(row.phaseTitle, "Show retries");
  const [plain] = stepTimelineEvents([step("s2")], spoken, new Map());
  assertEquals("phaseTitle" in plain, false);
});

Deno.test("a step row keeps the record's time and shows a person's reading of it", () => {
  const [row] = stepTimelineEvents(
    [step("s1")],
    t,
    new Map(),
    (iso) => `read:${iso}`,
  );
  assertEquals(row.time, "2026-11-20T09:02:00.000Z");
  assertEquals(row.timeLabel, "read:2026-11-20T09:02:00.000Z");
});

Deno.test("without a formatter a row shows the record's own time", () => {
  const [row] = stepTimelineEvents([step("s1")], t);
  assertEquals(row.timeLabel, row.time);
});

Deno.test("the list holds the steps and nothing about the run itself", () => {
  // The run line says queued, completed, failed or blocked once; no step list
  // row repeats it, so a run with no steps has no rows at all.
  assertEquals(stepTimelineEvents([], t), []);
  assertEquals(
    stepTimelineEvents([step("s1"), step("s2", { status: "failed" })], t)
      .map((row) => [row.id, row.status]),
    [["s1", "complete"], ["s2", "failed"]],
  );
});

Deno.test("a step reads as its title, or as its key in words", () => {
  assertEquals(
    stepTitle(t, { stepKey: "implement" }),
    "tasks.timeline.step.implement",
  );
  assertEquals(stepTitle(t, { stepKey: "flow.hold" }), "Flow hold");
  assertEquals(stepTitle(t, { stepKey: "design_signoff" }), "Design signoff");
  assertEquals(
    stepTimelineEvents([step("s1", { stepKey: "flow.hold" })], t)[0]!.title,
    "Flow hold",
  );
});

const withPass =
  ((key: string, values?: Record<string, unknown>) =>
    values === undefined
      ? key
      : `${values.step}, pass ${values.pass}`) as typeof t;

Deno.test("each pass of a repeated step is named by its pass number", () => {
  const steps = [
    step("s1", { stepKey: "gate", iteration: 0 }),
    step("s2", { stepKey: "gate", iteration: 1 }),
    step("s3", { stepKey: "flow.hold", iteration: 0 }),
  ];
  assertEquals(
    [...stepLabels(withPass, steps)],
    [["s1", "Gate, pass 1"], ["s2", "Gate, pass 2"], ["s3", "Flow hold"]],
  );
  assertEquals(
    stepTimelineEvents(steps, withPass).map((row) => row.title),
    ["Gate, pass 1", "Gate, pass 2", "Flow hold"],
  );
});

const named =
  ((key: string, values?: Record<string, unknown>) =>
    values === undefined
      ? key
      : `${key.split(".").at(-1)}:${
        Object.values(values).join(":")
      }`) as typeof t;

const team = (pass: number, deciding?: true) => [
  { loop: "route" as const, pass, max: 3, ...(deciding && { deciding }) },
];

Deno.test("a team visit reads as its seat and turn, and one sent to decide as deciding, whichever turn it is", () => {
  assertEquals(
    stepTitle(named, { stepKey: "team@2.lead_reviewer", passes: team(2) }),
    "turn:Lead reviewer:2",
  );
  assertEquals(
    stepTitle(named, { stepKey: "team@3.writer", passes: team(3, true) }),
    "decides:Writer",
  );
  assertEquals(
    stepTitle(named, { stepKey: "team@2.writer", passes: team(2, true) }),
    "decides:Writer",
  );
  assertEquals(
    stepTitle(named, { stepKey: "team@3.writer", passes: team(3) }),
    "turn:Writer:3",
  );
  assertEquals(
    [
      ...stepLabels(named, [
        step("s1", { stepKey: "team@1.writer", passes: team(1) }),
      ]),
    ],
    [["s1", "turn:Writer:1"]],
  );
});

Deno.test("a team visit the gates sent the work to says what it was heading for", () => {
  const sent = stepTimelineEvents(
    [
      step("s1", {
        stepKey: "team@2.qa",
        passes: [{
          loop: "route",
          pass: 2,
          max: 3,
          gatedFor: "done",
          gatedForExit: true,
        }],
      }),
      step("s2", { stepKey: "team@1.writer", passes: team(1) }),
    ] as never,
    named,
  );
  assertEquals(sent[0].gateNote, "sentFirst:Qa:done");
  assertEquals(sent[1].gateNote, undefined);
});

Deno.test("a gated team exit stays as its id and a gated seat reads as its title", () => {
  const sent = stepTimelineEvents(
    [
      step("s1", {
        stepKey: "team@2.qa",
        passes: [{
          loop: "route",
          pass: 2,
          max: 3,
          gatedFor: "done",
          gatedForExit: true,
        }],
      }),
      step("s2", {
        stepKey: "team@3.qa",
        passes: [{ loop: "route", pass: 3, max: 3, gatedFor: "reviewer" }],
      }),
    ] as never,
    named,
  );
  assertEquals(sent[0].gateNote, "sentFirst:Qa:done");
  assertEquals(sent[1].gateNote, "sentFirst:Qa:Reviewer");
});

Deno.test("a repeat reads as a round and a for-each as an item, outer loops included", () => {
  assertEquals(
    stepTitle(named, {
      stepKey: "fixes@1.repair",
      passes: [{ loop: "repeat", pass: 1, max: 4 }],
    }),
    "round:Repair:1",
  );
  assertEquals(
    stepTitle(named, {
      stepKey: "files@2.fixes@3.repair",
      passes: [
        { loop: "forEach", pass: 2, max: 5 },
        { loop: "repeat", pass: 3, max: 3 },
      ],
    }),
    "item:round:Repair:3:2",
  );
});

Deno.test("only a seat stopped by its limit is told to raise it", () => {
  const reason = (code: string) =>
    stepTimelineEvents(
      [step("s1", { status: "failed", error: { code } })],
      t,
    )[0]!.reason;
  assertEquals(reason("FREEFORM_HANDOFF_CAPPED"), "tasks.timeline.seatCapped");
  assertEquals(
    reason("FREEFORM_HANDOFF_CAPPED_TIME"),
    "tasks.timeline.seatCapped",
  );
  assertEquals(reason("FREEFORM_HANDOFF_INVALID"), undefined);
});

Deno.test("a loop step the server did not place keeps its number, and the first attempt reads as the step", () => {
  assertEquals(
    stepTitle(named, { stepKey: "fixes@2.repair" }),
    "numbered:Repair:2",
  );
  assertEquals(stepTitle(named, { stepKey: "fixes@0.repair" }), "Repair");
});

Deno.test("requests from two turns of a team read apart", () => {
  const request = (pass: number) =>
    ({
      stepKey: `team@${pass}.reviewer`,
      passes: team(pass),
    }) as unknown as RunRequestResponse;
  assertEquals(stepWords(named, request(1)), "turn:Reviewer:1");
  assertEquals(stepWords(named, request(2)), "turn:Reviewer:2");
  assertEquals(
    stepWords(named, { stepKey: "implement" } as RunRequestResponse),
    "implement",
  );
  assertEquals(
    stepWords(named, { stepKey: null } as RunRequestResponse),
    null,
  );
});

Deno.test("a step whose saved file failed its check says why, and the run takes that line (#446)", () => {
  const failed = (fileCheck: string) =>
    step("s1", { status: "failed", error: { fileCheck, message: "raw" } });
  const reasons = [
    ["probe-abandoned", "abandoned"],
    ["bytes-missing", "missing"],
    ["too-large", "tooLarge"],
    ["malformed", "malformed"],
    ["unreadable", "unreadable"],
    ["refused", "refused"],
    ["a-check-added-later", "refused"],
  ];
  for (const [fileCheck, name] of reasons) {
    const key = `tasks.timeline.fileCheck.${name}`;
    assertEquals(stepTimelineEvents([failed(fileCheck)], t)[0].reason, key);
    assertEquals<unknown>(runFileCheckLine([step("s0"), failed(fileCheck)]), {
      key,
    });
  }
  const sentence = "A render can last at most 1 second, and this file lasts 2.";
  assertEquals(
    runFileCheckLine([
      step("s1", {
        status: "failed",
        error: { fileCheck: "refused", fileRule: sentence },
      }),
    ]),
    { key: "tasks.timeline.fileCheck.rule", values: { sentence } },
  );
  assertEquals(
    runFileCheckLine([
      step("s0", { status: "failed", error: { code: "OTHER" } }),
      step("s1", { error: { fileCheck: "malformed" } }),
    ]),
    undefined,
  );
});

const turn = (
  status: string,
  pass: Record<string, unknown>,
  code?: string,
) =>
  step("s1", {
    stepKey: "team@2.writer",
    status,
    error: code === undefined ? null : { code },
    passes: [{ loop: "route", pass: 2, max: 9, ...pass }],
  });

Deno.test("a stopped team turn says why and that one more turn follows", () => {
  const stopped = turn(
    "failed",
    { ifStuck: "extra_turn" },
    "FREEFORM_HANDOFF_CAPPED_COST",
  );
  assertEquals(stuckTurnOf(spoken, stopped), {
    badge: "tasks.run.stuck.badge.stopped()",
    note: "tasks.run.stuck.limit(cost)",
  });
  const [row] = stepTimelineEvents([stopped], spoken);
  assertEquals(
    [row.status, row.description, row.reason, row.turnNote],
    ["blocked", "", undefined, "tasks.run.stuck.limit(cost)"],
  );
  assertEquals(
    stuckTurnOf(
      spoken,
      turn(
        "failed",
        { ifStuck: "extra_turn" },
        "FREEFORM_HANDOFF_OFF_PATH",
      ),
    ).note,
    "tasks.run.stuck.handoff(off_path)",
  );
});

Deno.test("a second stop names who decides, and the last one says what to do next", () => {
  assertEquals(
    stuckTurnOf(
      spoken,
      turn(
        "failed",
        { ifStuck: "escalate", escalation: "lead", extraTurn: true },
        "FREEFORM_HANDOFF_MISSING",
      ),
    ),
    {
      badge: "tasks.run.stuck.badge.stuck()",
      note: "tasks.run.stuck.again(Lead)",
    },
  );
  const [row] = stepTimelineEvents([
    turn(
      "failed",
      { ifStuck: "fail", extraTurn: true },
      "FREEFORM_HANDOFF_CAPPED_TIME",
    ),
  ], spoken);
  assertEquals(
    [row.status, row.reason, row.turnNote],
    ["failed", "tasks.run.stuck.failed(Writer)", undefined],
  );
});

Deno.test("an extra turn and a deciding turn say why they exist", () => {
  assertEquals(
    stuckTurnOf(
      spoken,
      turn("running", { extraTurn: true, ifStuck: "escalate" }),
    ),
    { note: "tasks.run.stuck.extraTurn()" },
  );
  assertEquals(
    stuckTurnOf(spoken, turn("running", { stuckSeat: "writer" })),
    { note: "tasks.run.stuck.deciding(Writer)" },
  );
  assertEquals(stuckTurnOf(spoken, step("s2")), {});
});
