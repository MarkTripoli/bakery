import { assertEquals } from "@std/assert";
import { createTranslator } from "../../packages/i18n/src/index.ts";
import {
  exitsLine,
  filledBy,
  handsToLine,
  holdsSeatRunsCannotStart,
  onlyAfter,
  type Say,
  seatGateLine,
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
      uses: "agent.review",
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
      uses: "task.brief",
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
      { id: "lead", call: { workflow: "release-check" }, handsTo: [] },
    ]
  ) {
    assertEquals(
      holdsSeatRunsCannotStart(team(agent, other)),
      true,
      JSON.stringify(other),
    );
  }
});

Deno.test("without an escalation the entry seat decides, and without any seat to ask only the limit shows", () => {
  const { escalation: _, ...rest } = authored;
  assertEquals(
    teamSubtitle(routeOf(rest), say),
    "Up to 4 handoffs, then Writer decides.",
  );
  const lone = routeOf({ ...rest, entry: "missing" });
  assertEquals(teamSubtitle(lone, say), "Up to 4 handoffs.");
  assertEquals(teamLimitLines(lone, say), [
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
  assertEquals(filledBy(spare, say), "Agent: Helper");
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

Deno.test("the side panel lists seats, exits and limits", () => {
  const route = routeOf(authored);
  assertEquals(teamSeatRows(route, say, "en", () => "Ada"), [
    {
      id: "writer",
      seat: "Writer",
      filledBy: "Agent: Ada",
      handsTo: "Reviewer",
      onlyAfter: "—",
      entry: true,
    },
    {
      id: "reviewer",
      seat: "Reviewer",
      filledBy: "Agent: Reviewer",
      handsTo: "Writer, done",
      onlyAfter: "—",
      entry: false,
    },
    {
      id: "lead",
      seat: "Lead",
      filledBy: "Person: Editor",
      handsTo: "dropped",
      onlyAfter: "—",
      entry: false,
    },
    {
      id: "spare",
      seat: "Spare",
      filledBy: "Agent: Helper",
      handsTo: "Doesn't hand on",
      onlyAfter: "—",
      entry: false,
    },
  ]);
  assertEquals(teamExitRows(route, say, "en"), [
    { exit: "done", reachedFrom: "Reviewer", onlyAfter: "—" },
    { exit: "dropped", reachedFrom: "Lead", onlyAfter: "—" },
  ]);
  assertEquals(teamLimitLines(route, say), [
    "Up to 4 handoffs.",
    "Up to 3 handoffs between the same two seats.",
    "Then Lead is asked to decide.",
  ]);
  assertEquals(
    teamLimitLines(routeOf({ ...authored, maxPingPong: 1 }), say)[1],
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
      "Spare, Agent: Helper",
    ],
  );
});

Deno.test("a seat with no name is named by its id, never by its action", () => {
  const route = routeOf({
    entry: "writer",
    maxHops: 2,
    exits: ["done"],
    seats: [
      { id: "writer", uses: "workflow.noop", handsTo: ["reviewer"] },
      { id: "reviewer", uses: "workflow.noop", handsTo: ["writer", "done"] },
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
    teamLimitLines(route, say).at(-1),
    "If a seat hands work on too early, Bakery sends it to the first seat still owed a turn.",
  );
  assertEquals(teamLimitLines(routeOf(authored), say).length, 3);
});
