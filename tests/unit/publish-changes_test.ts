import { assertEquals } from "@std/assert";
import { publishChanges } from "../../apps/web/src/pages/library/publish-changes.ts";
import { createTranslator } from "../../packages/i18n/src/index.ts";

const t = (key: string) => key.split(".").at(-1)!;
const brief = { id: "brief", uses: "task.brief" };
const work = { id: "work", uses: "harness.implement" };
const loop = (max: number) => ({
  id: "again",
  repeat: { max, steps: [{ id: "fix", uses: "harness.implement" }] },
});

Deno.test("the same steps in another key order are no change", () => {
  const changes = publishChanges(
    { steps: [{ uses: "task.brief", id: "brief" }] },
    { steps: [brief] },
    t,
    "en",
  );
  assertEquals(changes.differs, false);
});

Deno.test("steps are listed as new, changed and removed by name", () => {
  const changes = publishChanges(
    { steps: [brief, work] },
    { steps: [{ ...brief, name: "Set the scene" }, loop(3)] },
    t,
    "en",
  );
  assertEquals(changes.added, ["repeat", "harnessImplement"]);
  assertEquals(changes.changed, ["Set the scene"]);
  assertEquals(changes.removed, ["harnessImplement"]);
});

Deno.test("a repeat number alone changes the block and nothing inside it", () => {
  const changes = publishChanges(
    { steps: [loop(3)] },
    { steps: [loop(5)] },
    t,
    "en",
  );
  assertEquals(
    [changes.added, changes.changed, changes.removed, changes.limits.length],
    [[], [], [], 1],
  );
});

Deno.test("a move is reported as a change of order only", () => {
  const changes = publishChanges(
    { steps: [brief, work] },
    { steps: [work, brief] },
    t,
    "en",
  );
  assertEquals(changes.changed, []);
  assertEquals(changes.reordered, true);
});

Deno.test("a first version lists every step as new", () => {
  const changes = publishChanges(null, { steps: [brief, work] }, t, "en");
  assertEquals(changes.added, ["taskBrief", "harnessImplement"]);
  assertEquals(changes.settings, false);
});

Deno.test("a change outside the steps is a change of settings", () => {
  const changes = publishChanges(
    { description: "a", steps: [brief] },
    { description: "b", steps: [brief] },
    t,
    "en",
  );
  assertEquals(changes.settings, true);
});

Deno.test("blocks are named as the diagram names them, and wrappers are not listed", () => {
  const changes = publishChanges(
    null,
    {
      steps: [
        { id: "flow", steps: [brief] },
        {
          id: "repair",
          repeat: {
            max: 2,
            steps: [
              { id: "mend", uses: "harness.repair" },
              { id: "look", uses: "review.independent" },
            ],
          },
        },
      ],
    },
    t,
    "en",
  );
  assertEquals(changes.added, [
    "taskBrief",
    "fixUntilPasses",
    "harnessRepair",
    "reviewIndependent",
  ]);
});

Deno.test("a change to a wrapper alone is still something to publish", () => {
  const changes = publishChanges(
    { steps: [{ id: "flow", steps: [brief] }] },
    { steps: [{ id: "flow", if: "$inputs.go", steps: [brief] }] },
    t,
    "en",
  );
  assertEquals([changes.changed, changes.grouped], [[], true]);
});

const gate = (name: string) => ({
  id: "approve",
  uses: "human.approval",
  name,
});
const twoGates = (first: string) => ({
  steps: [
    { id: "a", steps: [gate(first)] },
    { id: "b", steps: [gate("Approve the plan")] },
  ],
});

Deno.test("a change to the first of two steps that share an id is listed", () => {
  const changes = publishChanges(
    twoGates("Approve the requirements"),
    twoGates("Approve the budget"),
    t,
    "en",
  );
  assertEquals(changes.changed, ["Approve the budget"]);
  assertEquals(changes.differs, true);
  assertEquals(publishChanges(null, twoGates("One"), t, "en").added, [
    "One",
    "Approve the plan",
  ]);
});

Deno.test("adding or removing a group around a step is something to publish", () => {
  for (
    const wrapper of [
      { id: "g", steps: [brief] },
      { id: "g", if: "$input.go", steps: [brief] },
    ]
  ) {
    for (
      const [before, after] of [[[wrapper], [brief]], [[brief], [wrapper]]]
    ) {
      const changes = publishChanges(
        { steps: before },
        { steps: after },
        t,
        "en",
      );
      assertEquals(
        [changes.added, changes.removed, changes.grouped, changes.differs],
        [[], [], true, true],
      );
    }
  }
});

Deno.test("a plan gate is listed once, by the name its card shows", () => {
  const changes = publishChanges(
    null,
    {
      steps: [{
        id: "gate",
        branch: {
          when: '$input.gates == "plan"',
          then: [gate("Approve the plan")],
        },
      }],
    },
    t,
    "en",
  );
  assertEquals(changes.added, ["Approve the plan"]);
});

Deno.test("the closing stop is called End", () => {
  const changes = publishChanges(
    null,
    {
      steps: [brief, { id: "done", uses: "workflow.stop" }],
    },
    t,
    "en",
  );
  assertEquals(changes.added, ["taskBrief", "pathEnd"]);
});

Deno.test("a limit change says the new and the old number", () => {
  const changes = publishChanges(
    { steps: [loop(2)] },
    { steps: [loop(3)] },
    t,
    "en",
  );
  assertEquals(changes.limits, [{
    name: "repeat",
    unit: "tries",
    max: 3,
    was: 2,
  }]);
  assertEquals(changes.changed, []);
});

Deno.test("a difference the list cannot name still counts", () => {
  const changes = publishChanges(
    { steps: [brief], extra: [] },
    { steps: [brief, 1], extra: [] },
    t,
    "en",
  );
  assertEquals([changes.other, changes.differs], [true, true]);
});

const english = createTranslator({ locale: "en", surface: "unit" });
const seat = (id: string, handsTo: string[], name?: string) => ({
  id,
  uses: "workflow.noop",
  handsTo,
  ...(name === undefined ? {} : { name }),
});
const team = (over: Record<string, unknown> = {}, name?: string) => ({
  id: "team",
  ...(name === undefined ? {} : { name }),
  route: {
    entry: "writer",
    maxHops: 4,
    exits: ["done"],
    seats: [
      seat("writer", ["reviewer"], "Writer"),
      seat("reviewer", ["writer", "done"]),
    ],
    ...over,
  },
});

Deno.test("a first publish lists a team as one card with its seats", () => {
  const changes = publishChanges(
    null,
    {
      steps: [team({}, "Draft and review")],
    },
    english,
    "en",
  );
  assertEquals(changes.added, ["Draft and review (seats: Writer, reviewer)"]);
  const plain = publishChanges(null, { steps: [team()] }, english, "en");
  assertEquals(plain.added, ["Team (seats: Writer, reviewer)"]);
});

Deno.test("a team's limit, exits, entry and escalation changes are said in words", () => {
  const changes = publishChanges(
    { steps: [team()] },
    {
      steps: [team({
        maxHops: 9,
        exits: ["done", "dropped"],
        entry: "reviewer",
        escalation: "writer",
      })],
    },
    english,
    "en",
  );
  assertEquals(changes.teams, [
    "Team: Up to 9 handoffs. Before: 4.",
    "Team: Ends when: done or dropped. Before: done.",
    "Team: Starts with reviewer. Before: Writer.",
  ]);
  assertEquals(changes.changed, []);
  assertEquals(changes.other, false);
  const asked = publishChanges(
    { steps: [team()] },
    { steps: [team({ escalation: "reviewer" })] },
    english,
    "en",
  );
  assertEquals(asked.teams, [
    "Team: reviewer decides at the limit. Before: Writer.",
  ]);
});

Deno.test("a team's gates are said in words, added, changed and removed", () => {
  const gated = (gates: unknown) => ({ steps: [team({ gates })] });
  const line = (before: unknown, after: unknown) =>
    publishChanges(gated(before), gated(after), english, "en");
  assertEquals(
    line(undefined, [{ to: "done", after: ["writer", "reviewer"] }]).teams,
    ["Team: done only after Writer and reviewer. Before: any time."],
  );
  assertEquals(
    line([{ to: "done", after: ["writer", "reviewer"] }], [{
      to: "done",
      after: ["writer"],
    }]).teams,
    [
      "Team: done only after Writer. Before: only after Writer and reviewer.",
    ],
  );
  assertEquals(
    line([{ to: "done", after: ["writer"] }], undefined).teams,
    ["Team: done any time. Before: only after Writer."],
  );
  assertEquals(
    line(undefined, [{ to: "reviewer", after: ["writer"] }]).teams,
    ["Team: reviewer gets work only after Writer. Before: any time."],
  );
  const same = line([{ to: "done", after: ["writer"] }], [{
    to: "done",
    after: ["writer"],
  }]);
  assertEquals(same.teams, []);
  assertEquals(same.changed, []);
});

Deno.test("a team's ping-pong limit change is said in words, and naming the default is no change", () => {
  const changes = publishChanges(
    { steps: [team()] },
    { steps: [team({ maxPingPong: 1 })] },
    english,
    "en",
  );
  assertEquals(changes.teams, [
    "Team: up to 1 handoff between the same two seats. Before: 3.",
  ]);
  assertEquals(changes.changed, []);
  const spelled = publishChanges(
    { steps: [team()] },
    { steps: [team({ maxPingPong: 3 })] },
    english,
    "en",
  );
  assertEquals(spelled.teams, []);
  assertEquals(spelled.changed, []);
});

Deno.test("a team whose seats changed is a changed card, not loose steps", () => {
  const changes = publishChanges(
    { steps: [team()] },
    { steps: [team({ seats: [seat("writer", ["done"])] })] },
    english,
    "en",
  );
  assertEquals(changes.changed, ["Team"]);
  assertEquals(changes.added, []);
  assertEquals(changes.removed, []);
});

Deno.test("a team's changed exits are listed in the reader's locale", () => {
  const pseudo = createTranslator({ locale: "ar-XB", surface: "unit" });
  const changes = publishChanges(
    { steps: [team()] },
    { steps: [team({ exits: ["done", "dropped"] })] },
    pseudo,
    "ar-XB",
  );
  assertEquals(changes.teams.length, 1);
  assertEquals(changes.teams[0].includes("done أو dropped"), true);
});

Deno.test("a team's run, session and counter limits are said when added, changed and removed", () => {
  const prWait = (max: number) => [{
    counter: "open_pull_requests",
    max,
    seats: ["writer", "reviewer"],
  }];
  const lines = (
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ) =>
    publishChanges(
      { steps: [team(before)] },
      { steps: [team(after)] },
      english,
      "en",
    ).teams;
  assertEquals(
    lines({}, { maxActiveItems: 12, counterLimits: prWait(5) }),
    [
      "Team: at most 12 runs at once. Before: no limit.",
      "Team: Writer and reviewer wait at 5 open pull requests. Before: no wait.",
    ],
  );
  assertEquals(
    lines({ maxSessions: 8, counterLimits: prWait(3) }, {
      counterLimits: prWait(5),
    }),
    [
      "Team: no limit on seats working. Before: at most 8.",
      "Team: Writer and reviewer wait at 5 open pull requests. Before: at 3 open pull requests.",
    ],
  );
  assertEquals(
    lines({ maxActiveItems: 12, counterLimits: prWait(5) }, {
      maxActiveItems: 4,
    }),
    [
      "Team: at most 4 runs at once. Before: at most 12.",
      "Team: no wait on open pull requests. Before: Writer and reviewer wait at 5 open pull requests.",
    ],
  );
  const held = (max: number, seats: string[]) => ({
    counterLimits: [{ counter: "items_held", max, seats }],
  });
  assertEquals(lines({}, held(1, ["writer"])), [
    "Team: Writer waits at 1 other unfinished run. Before: no wait.",
  ]);
  assertEquals(lines(held(2, ["writer", "reviewer"]), {}), [
    "Team: no wait on unfinished runs. Before: Writer and reviewer wait at 2 other unfinished runs.",
  ]);
});
