import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { machinesPathOf } from "../../apps/web/src/app/machines-path.ts";
import { foundAgents } from "../../apps/web/src/pages/machine-found-agents.ts";

test("an old Settings machines link lands on the Machines page it meant", () => {
  assertEquals(machinesPathOf("/settings/machines", ""), "/machines");
  assertEquals(machinesPathOf("/settings/machines/", ""), "/machines");
  assertEquals(machinesPathOf("/settings/machines/m1", ""), "/machines/m1");
  assertEquals(
    machinesPathOf("/settings/machines/m1", "?tab=accounts"),
    "/machines/m1/accounts",
  );
  assertEquals(
    machinesPathOf("/settings/machines/m1", "?tab=elsewhere"),
    "/machines/m1",
  );
  assertEquals(
    machinesPathOf("/settings/machines/m1/checks", "?tab=accounts"),
    "/machines/m1/checks",
  );
});

test("the machines list names only the coding agents the machine found", () => {
  assertEquals(
    foundAgents([
      { agentKey: "codex" },
      { agentKey: null },
      { agentKey: "claude_code" },
      { agentKey: "unknown_agent" },
      {},
    ]),
    ["claude", "codex"],
  );
  assertEquals(foundAgents([]), []);
});
