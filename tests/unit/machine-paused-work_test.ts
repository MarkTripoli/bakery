import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { pausedWork } from "../../apps/web/src/pages/machine-page-state.ts";

test("a blocked harness names its agent instead of the capability id", () => {
  assertEquals(pausedWork(["harness:claude_code"]), {
    messageKey: "machines.banner.agentOnly",
    needs: [{ kind: "agent", agent: "claude" }],
  });
});

test("several blocked harnesses name each agent once", () => {
  assertEquals(
    pausedWork(["harness:claude_code", "harness:codex", "harness:claude_code"]),
    {
      messageKey: "machines.banner.agentOnly",
      needs: [
        { kind: "agent", agent: "claude" },
        { kind: "agent", agent: "codex" },
      ],
    },
  );
});

test("other blocked capabilities keep the access wording", () => {
  assertEquals(pausedWork(["git"]), {
    messageKey: "machines.banner.capabilityOnly",
    needs: [{ kind: "capability", id: "git" }],
  });
});

test("a harness blocked with another capability lists the agent and the capability", () => {
  assertEquals(pausedWork(["git", "harness:codex"]), {
    messageKey: "machines.banner.capabilityOnly",
    needs: [
      { kind: "agent", agent: "codex" },
      { kind: "capability", id: "git" },
    ],
  });
});

test("a harness no agent is known for is shown as its id", () => {
  assertEquals(pausedWork(["harness:somethingelse"]), {
    messageKey: "machines.banner.capabilityOnly",
    needs: [{ kind: "capability", id: "harness:somethingelse" }],
  });
});
