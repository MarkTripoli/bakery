import { assertEquals } from "@std/assert";
import { createTranslator } from "../../packages/i18n/src/index.ts";
import {
  capacityInline,
  capacityLine,
  exitsLine,
  filledBy,
  handsToLine,
  holdsSeatRunsCannotStart,
  onlyAfter,
  type Say,
  seatGateLine,
  seatLimitInline,
  seatLimitLine,
  teamExitRows,
  teamLimitLines,
  teamSeatRows,
  teamSubtitle,
  teamTitle,
} from "../../apps/web/src/pages/library/team-route.ts";
import {
  treeOf,
  type TreeRoute,
} from "../../apps/web/src/pages/library/workflow-tree.ts";

const say = createTranslator({
  locale: "en",
  surface: "unit",
}) as unknown as Say;

const routeOf = (route: Record<string, unknown>, name?: string): TreeRoute => {
  const box = treeOf({
    steps: [{ id: "team", ...(name === undefined ? {} : { name }), route }],
  }).nodes[0];
  if (box.kind !== "group" || box.route === undefined) {
    throw new Error("the route must draw as a team box");
  }
  return box.route;
};

const authored = {
  entry: "writer",
  maxHops: 4,
  exits: ["done", "dropped"],
  escalation: "lead",
  seats: [
    {
      id: "reviewer",
      name: "Reviewer",
      uses: "agent.freeform",
      handsTo: ["writer", "done"],
    },
    {
      id: "lead",
      name: "Lead",
      uses: "human.approval",
      role: "Editor",
      handsTo: ["dropped"],
    },
    {
      id: "writer",
      name: "Writer",
      uses: "agent.freeform",
      agentVersionId: "av-1",
      handsTo: ["reviewer"],
    },
    {
      id: "spare",
      name: "Spare",
      uses: "task.brief",
      role: "Helper",
      handsTo: [],
    },
  ],
};

Deno.test("the team box says its name, its limit and who decides", () => {
  const route = routeOf(authored, "Draft and review");
  assertEquals(teamTitle(route, say), "Team: Draft and review");
  assertEquals(teamTitle(routeOf(authored), say), "Team");
  assertEquals(
    teamSubtitle(route, say),
    "Up to 4 handoffs, then Lead decides.",
  );
  assertEquals(exitsLine(route, say, "en"), "Ends when: done, dropped");
});

Deno.test("only a team with a seat that is neither an agent session nor a person cannot be started", () => {
  const agent = { id: "writer", uses: "agent.freeform", handsTo: ["done"] };
  const team = (...seats: Record<string, unknown>[]) =>
    routeOf({ ...authored, seats });
  assertEquals(
    holdsSeatRunsCannotStart(team(agent, { ...agent, id: "reviewer" })),
    false,
  );
  assertEquals(
    holdsSeatRunsCannotStart(
      team(agent, { id: "lead", uses: "human.approval", handsTo: [] }),
    ),
    false,
  );
  for (
    const other of [
      { id: "lead", uses: "task.brief", handsTo: [] },
    ]
  ) {
    assertEquals(
      holdsSeatRunsCannotStart(team(agent, other)),
      true,
      JSON.stringify(other),
    );
  }
});

Deno.test("a seat filled by a workflow does not stop a team from starting", () => {
  const agent = { id: "writer", uses: "agent.freeform", handsTo: ["done"] };
  const workflow = { id: "lead", call: { workflow: "version-1" }, handsTo: [] };
  assertEquals(
    holdsSeatRunsCannotStart(
      routeOf({ ...authored, seats: [agent, workflow] }),
    ),
    false,
  );
});

Deno.test("without an escalation the entry seat decides, and without any seat to ask only the limit shows", () => {
  const { escalation: _, ...rest } = authored;
  assertEquals(
    teamSubtitle(routeOf(rest), say),
    "Up to 4 handoffs, then Writer decides.",
  );
  const lone = routeOf({ ...rest, entry: "missing" });
  assertEquals(teamSubtitle(lone, say), "Up to 4 handoffs.");
  assertEquals(teamLimitLines(lone, say, "en"), [
    "Up to 4 handoffs.",
    "Up to 3 handoffs between the same two seats.",
    "Then the run stops.",
  ]);
});

Deno.test("each seat card says what fills it and where it hands to", () => {
  const route = routeOf(authored);
  const [writer, reviewer, lead, spare] = route.seats;
  assertEquals(
    filledBy(writer, say, (id) => id === "av-1" ? "Ada" : undefined),
    "Agent: Ada",
  );
  assertEquals(filledBy(lead, say), "Person: Editor");
  assertEquals(filledBy(spare, say), "Step: Write the task brief");
  assertEquals(handsToLine(route, writer, say), "Hands to Reviewer");
  assertEquals(handsToLine(route, reviewer, say), "Hands to Writer, done");
  assertEquals(handsToLine(route, spare, say), "Doesn't hand on");
});

Deno.test("a seat that calls a workflow is filled by that workflow", () => {
  const route = routeOf({
    ...authored,
    seats: [{
      id: "writer",
      uses: "task.brief",
      call: { workflow: "Drafting" },
      handsTo: ["done"],
    }],
  });
  assertEquals(filledBy(route.seats[0], say), "Workflow: Drafting");
});

Deno.test("a seat filled by a workflow names the workflow and its version", () => {
  const route = routeOf({
    ...authored,
    seats: [{ id: "writer", call: { workflow: "v-1" }, handsTo: ["done"] }],
  });
  assertEquals(
    filledBy(
      route.seats[0],
      say,
      undefined,
      (id) => id === "v-1" ? { name: "Drafting", revision: 3 } : undefined,
    ),
    "Workflow: Drafting, version 3",
  );
});

Deno.test("the side panel lists seats, exits and limits", () => {
  const route = routeOf(authored);
  assertEquals(teamSeatRows(route, say, "en", () => "Ada"), [
    {
      id: "writer",
      seed: {
        kind: "agent",
        agentVersionId: "av-1",
        role: "",
        call: null,
      },
      seat: "Writer",
      filledBy: "Agent: Ada",
      handsTo: "Reviewer",
      onlyAfter: "—",
      capacity: undefined,
      waits: undefined,
      entry: true,
    },
    {
      id: "reviewer",
      seed: { kind: "agent", agentVersionId: null, role: "", call: null },
      seat: "Reviewer",
      filledBy: "Agent: Reviewer",
      handsTo: "Writer, done",
      onlyAfter: "—",
      capacity: undefined,
      waits: undefined,
      entry: false,
    },
    {
      id: "lead",
      seed: {
        kind: "person",
        agentVersionId: null,
        role: "Editor",
        call: null,
      },
      seat: "Lead",
      filledBy: "Person: Editor",
      handsTo: "dropped",
      onlyAfter: "—",
      capacity: undefined,
      waits: undefined,
      entry: false,
    },
    {
      id: "spare",
      seed: { kind: "agent", agentVersionId: null, role: "Helper", call: null },
      seat: "Spare",
      filledBy: "Step: Write the task brief",
      handsTo: "Doesn't hand on",
      onlyAfter: "—",
      capacity: undefined,
      waits: undefined,
      entry: false,
    },
  ]);
  assertEquals(teamExitRows(route, say, "en"), [
    { exit: "done", reachedFrom: "Reviewer", onlyAfter: "—" },
    { exit: "dropped", reachedFrom: "Lead", onlyAfter: "—" },
  ]);
  assertEquals(teamLimitLines(route, say, "en"), [
    "Up to 4 handoffs.",
    "Up to 3 handoffs between the same two seats.",
    "Then Lead is asked to decide.",
  ]);
  assertEquals(
    teamLimitLines(routeOf({ ...authored, maxPingPong: 1 }), say, "en")[1],
    "Up to 1 handoff between the same two seats.",
  );
});

Deno.test("outline rows name each seat with what fills it", () => {
  const route = routeOf(authored);
  assertEquals(
    route.seats.map((seat) =>
      say("library.editor.team.outlineSeat" as never, {
        seat: seat.step.name ?? seat.id,
        filled: filledBy(seat, say),
      })
    ),
    [
      "Writer, Agent: Writer",
      "Reviewer, Agent: Reviewer",
      "Lead, Person: Editor",
      "Spare, Step: Write the task brief",
    ],
  );
});

Deno.test("a seat with no name is named by its id, never by its action", () => {
  const route = routeOf({
    entry: "writer",
    maxHops: 2,
    exits: ["done"],
    seats: [
      { id: "writer", uses: "agent.freeform", handsTo: ["reviewer"] },
      { id: "reviewer", uses: "agent.freeform", handsTo: ["writer", "done"] },
    ],
  });
  const [writer, reviewer] = route.seats;
  assertEquals(filledBy(writer, say), "Agent: writer");
  assertEquals(handsToLine(route, reviewer, say), "Hands to writer, done");
  assertEquals(
    teamSubtitle(route, say),
    "Up to 2 handoffs, then writer decides.",
  );
  assertEquals(teamSeatRows(route, say, "en").map((row) => row.seat), [
    "writer",
    "reviewer",
  ]);
});

const gated = {
  ...authored,
  gates: [
    { to: "done", after: ["writer", "reviewer", "lead"] },
    { to: "dropped", after: ["lead", "writer"] },
    { to: "reviewer", after: ["writer"] },
  ],
};

Deno.test('a gate reads "only after" on the exit or seat it guards', () => {
  const route = routeOf(gated);
  assertEquals(
    exitsLine(route, say, "en"),
    "Ends when: done (only after Writer, Reviewer, and Lead), dropped (only after Lead and Writer)",
  );
  const [writer, reviewer] = route.seats;
  assertEquals(seatGateLine(route, writer, say, "en"), undefined);
  assertEquals(
    seatGateLine(route, reviewer, say, "en"),
    "Gets work only after Writer.",
  );
  assertEquals(onlyAfter(route, "reviewer", say, "en"), "only after Writer");
  assertEquals(onlyAfter(route, "lead", say, "en"), undefined);
});

Deno.test("the side panel adds an Only after column and says what a gate does", () => {
  const route = routeOf(gated);
  assertEquals(
    teamSeatRows(route, say, "en").map((row) => [row.id, row.onlyAfter]),
    [
      ["writer", "—"],
      ["reviewer", "Writer"],
      ["lead", "—"],
      ["spare", "—"],
    ],
  );
  assertEquals(
    teamExitRows(route, say, "en").map((row) => row.onlyAfter),
    ["Writer, Reviewer, and Lead", "Lead and Writer"],
  );
  assertEquals(
    teamLimitLines(route, say, "en").at(-1),
    "If a seat hands work on too early, Bakery sends it to the first seat still owed a turn.",
  );
  assertEquals(teamLimitLines(routeOf(authored), say, "en").length, 3);
});

Deno.test("a seat's limit reads up to n at once, alone or beside its gate", () => {
  const route = routeOf({
    ...authored,
    gates: [{ to: "reviewer", after: ["writer"] }],
    seats: authored.seats.map((seat) =>
      seat.id === "writer"
        ? { ...seat, capacity: 3 }
        : seat.id === "reviewer"
        ? { ...seat, capacity: 2 }
        : seat
    ),
  });
  const seat = (id: string) => route.seats.find((one) => one.id === id)!;
  assertEquals(capacityLine(seat("writer"), say), "Up to 3 at once");
  assertEquals(capacityInline(seat("writer"), say), "up to 3 at once");
  assertEquals(
    seatGateLine(route, seat("writer"), say, "en"),
    "Up to 3 at once",
  );
  assertEquals(
    seatGateLine(route, seat("reviewer"), say, "en"),
    "Up to 2 at once · only after Writer",
  );
  assertEquals(capacityLine(seat("lead"), say), undefined);
  assertEquals(seatGateLine(route, seat("lead"), say, "en"), undefined);
  assertEquals(
    teamSeatRows(route, say, "en").map((row) => [row.id, row.capacity]),
    [
      ["writer", "Up to 3 at once"],
      ["reviewer", "Up to 2 at once"],
      ["lead", undefined],
      ["spare", undefined],
    ],
  );
});

Deno.test("a seat limit that is not a whole number from 1 is not drawn", () => {
  const route = routeOf({
    ...authored,
    seats: authored.seats.map((seat, index) => ({
      ...seat,
      capacity: [0, 1.5, "3", 4][index],
    })),
  });
  assertEquals(
    route.seats.map((seat) => [seat.id, seat.capacity]),
    [["writer", undefined], ["reviewer", undefined], ["lead", undefined], [
      "spare",
      4,
    ]],
  );
});

Deno.test("an items held limit says which seats the other runs are at", () => {
  const held = (max: number, seats: string[]) =>
    routeOf({
      ...authored,
      counterLimits: [{ counter: "items_held", max, seats }],
    });
  const one = held(1, ["writer"]);
  const writer = one.seats.find((seat) => seat.id === "writer")!;
  assertEquals(
    teamLimitLines(one, say, "en").at(-1),
    "Writer waits while another run that reached Writer is unfinished.",
  );
  assertEquals(
    teamLimitLines(held(2, ["writer", "reviewer"]), say, "en").at(-1),
    "Writer and Reviewer wait while 2 or more other runs that reached Writer or Reviewer are unfinished.",
  );
  assertEquals(
    seatLimitInline(held(2, ["writer"]), writer, say),
    "waits at 2 other unfinished runs",
  );
});

Deno.test("team limits and counter waits are said in the limits list and on the seats they hold", () => {
  const route = routeOf({
    ...authored,
    maxActiveItems: 12,
    maxSessions: 8,
    counterLimits: [{
      counter: "open_pull_requests",
      max: 5,
      seats: ["writer", "reviewer"],
    }],
    seats: authored.seats.map((seat) =>
      seat.id === "writer" ? { ...seat, capacity: 3 } : seat
    ),
  });
  const seat = (id: string) => route.seats.find((one) => one.id === id)!;
  assertEquals(teamLimitLines(route, say, "en").slice(-3), [
    "At most 12 runs at once.",
    "At most 8 seats working at once, across the team.",
    "Writer and Reviewer wait while 5 or more pull requests are open.",
  ]);
  assertEquals(
    seatLimitLine(route, seat("writer"), say),
    "Up to 3 at\u00a0once · waits at 5 open pull requests",
  );
  assertEquals(
    seatLimitLine(route, seat("reviewer"), say),
    "Waits at 5 open pull requests",
  );
  assertEquals(
    seatLimitInline(route, seat("reviewer"), say),
    "waits at 5 open pull requests",
  );
  assertEquals(seatLimitLine(route, seat("lead"), say), undefined);
  assertEquals(
    teamSeatRows(route, say, "en").map((row) => [row.capacity, row.waits]),
    [
      ["Up to 3 at\u00a0once", "waits at 5 open pull requests"],
      [undefined, "Waits at 5 open pull requests"],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
});
