import { assertEquals } from "@std/assert";
import {
  CHECK_POLLS,
  checkAgentsNow,
} from "../../apps/web/src/pages/machine-agent-check.ts";

const target = { organizationId: "org", id: "machine" };
const now = () => Promise.resolve();

function machine(phases: readonly (string | null)[]) {
  let at = 0;
  const calls: string[] = [];
  const answer = () => {
    const phase = phases[Math.min(at++, phases.length - 1)];
    return Promise.resolve(
      phase === null
        ? { ok: false as const, error: {} }
        : { ok: true as const, data: { id: "operation", phase } },
    );
  };
  return {
    calls,
    api: {
      workerMaintenance: {
        refreshInventory: () => {
          calls.push("create");
          return answer();
        },
        get: () => {
          calls.push("get");
          return answer();
        },
      },
    } as never,
  };
}

Deno.test("Check now follows the machine until the check has finished", async () => {
  const done = machine(["queued", "applying", "succeeded"]);
  assertEquals(await checkAgentsNow(done.api, target, now), true);
  assertEquals(done.calls, ["create", "get", "get"]);
});

Deno.test("a check that is refused, fails or stops answering did not work", async () => {
  for (const phases of [[null], ["queued", null], ["queued", "failed"]]) {
    assertEquals(
      await checkAgentsNow(machine(phases).api, target, now),
      false,
      String(phases),
    );
  }
});

Deno.test("a check that never finishes is given up on", async () => {
  const stuck = machine(["queued"]);
  assertEquals(await checkAgentsNow(stuck.api, target, now), false);
  assertEquals(stuck.calls.length, CHECK_POLLS + 1);
});
