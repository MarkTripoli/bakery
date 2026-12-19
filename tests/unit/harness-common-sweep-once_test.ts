import { assertEquals, assertRejects } from "../helpers/assert.ts";
import { sweepAttemptRootOnce } from "../../apps/worker/src/harness-common.ts";
import { test } from "node:test";

function gatedSweep() {
  let runs = 0;
  let release: () => void = () => {};
  let fail: (error: Error) => void = () => {};
  const gate = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return {
    sweep: () => {
      runs += 1;
      return gate;
    },
    runs: () => runs,
    release,
    fail,
  };
}

test("two concurrent attempts on one root run the sweep exactly once", async () => {
  const gated = gatedSweep();
  const root = "/state/concurrent-attempts-root";

  const first = sweepAttemptRootOnce(root, gated.sweep);
  const second = sweepAttemptRootOnce(root, gated.sweep);
  gated.release();
  await Promise.all([first, second]);
  await sweepAttemptRootOnce(root, gated.sweep);

  assertEquals(gated.runs(), 1);
});

test("a different root gets its own sweep", async () => {
  const gated = gatedSweep();
  gated.release();

  await sweepAttemptRootOnce("/state/root-one", gated.sweep);
  await sweepAttemptRootOnce("/state/root-two", gated.sweep);

  assertEquals(gated.runs(), 2);
});

test("a failed sweep reaches both waiters and the next attempt sweeps again", async () => {
  const failing = gatedSweep();
  const root = "/state/failing-sweep-root";

  const first = assertRejects(
    () => sweepAttemptRootOnce(root, failing.sweep),
    Error,
    "sweep refused",
  );
  const second = assertRejects(
    () => sweepAttemptRootOnce(root, failing.sweep),
    Error,
    "sweep refused",
  );
  failing.fail(new Error("sweep refused"));
  await Promise.all([first, second]);
  assertEquals(failing.runs(), 1);

  const retry = gatedSweep();
  retry.release();
  await sweepAttemptRootOnce(root, retry.sweep);

  assertEquals(retry.runs(), 1);
});
