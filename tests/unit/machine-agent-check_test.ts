import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  CHECK_POLLS,
  checkAgentsNow,
  checkSettled,
  NOTHING_FOUND_POLLS,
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

function reports(...detectedAt: (string | null)[]) {
  let at = 0;
  const read = () =>
    Promise.resolve(detectedAt[Math.min(at++, detectedAt.length - 1)]);
  return { read, count: () => at };
}

const newReport = () => reports("2026-11-29T10:00:00Z", "2026-11-29T10:01:00Z");

test("Check now follows the machine until the check has finished", async () => {
  const done = machine(["queued", "applying", "succeeded"]);
  assertEquals(
    await checkAgentsNow(done.api, target, newReport().read, now),
    true,
  );
  assertEquals(done.calls, ["create", "get", "get"]);
});

test("a check that is refused, fails or stops answering did not work", async () => {
  for (const phases of [[null], ["queued", null], ["queued", "failed"]]) {
    assertEquals(
      await checkAgentsNow(
        machine(phases).api,
        target,
        newReport().read,
        now,
      ),
      false,
      String(phases),
    );
  }
});

test("a check that never finishes is given up on", async () => {
  const stuck = machine(["queued"]);
  assertEquals(
    await checkAgentsNow(stuck.api, target, newReport().read, now),
    false,
  );
  assertEquals(stuck.calls.length, CHECK_POLLS + 1);
});

test("a finished check is not done until the machine's new report is read", async () => {
  const old = "2026-11-29T10:00:00Z";
  const late = reports(old, old, old, "2026-11-29T10:01:00Z");
  assertEquals(
    await checkAgentsNow(machine(["succeeded"]).api, target, late.read, now),
    true,
  );
  assertEquals(late.count(), 4);
});

test("a finished check whose report never arrives did not work", async () => {
  const same = reports("2026-11-29T10:00:00Z");
  assertEquals(
    await checkAgentsNow(machine(["succeeded"]).api, target, same.read, now),
    false,
  );
  assertEquals(same.count(), CHECK_POLLS + 1);
});

test("a machine with no coding agent before or after was still checked", async () => {
  const none = reports(null);
  assertEquals(
    await checkAgentsNow(machine(["succeeded"]).api, target, none.read, now),
    true,
  );
  assertEquals(none.count(), NOTHING_FOUND_POLLS + 1);
});

test("a check that throws, or a page that cannot refresh after it, settles as failed", async () => {
  const refused = () => Promise.reject(new Error("OFFLINE"));
  const done = () => Promise.resolve(true);
  assertEquals(
    [
      await checkSettled(done, () => Promise.resolve()),
      await checkSettled(() => Promise.resolve(false), done),
      await checkSettled(refused, done),
      await checkSettled(done, refused),
    ],
    [true, false, false, false],
  );
});
