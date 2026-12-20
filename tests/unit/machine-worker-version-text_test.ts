import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { WorkerResponse } from "../../apps/web/src/api/client.ts";
import { workerUpdateText } from "../../apps/web/src/pages/machine-worker-version.ts";

const translate =
  ((key: string, values: Record<string, string>) =>
    `${key} ${values.target} ${values.version}`) as never;

function row(
  reason: "integrity" | "start_failed" | null,
): Pick<
  WorkerResponse,
  "workerVersion" | "serverWorkerVersion" | "workerUpdate"
> {
  return {
    workerVersion: "1.0.0",
    serverWorkerVersion: "1.1.0",
    workerUpdate: {
      state: "rolled_back",
      targetVersion: "1.1.0",
      detail: null,
      reason,
      reportedAt: "2026-12-08T00:00:00.000Z",
    },
  };
}

test("a worker waiting to update names the runs it is waiting for", () => {
  const waiting = row(null);
  waiting.workerUpdate = {
    ...waiting.workerUpdate!,
    state: "waiting_for_idle",
    detail: "run-1,run-2",
  };
  const withRuns =
    ((key: string, values: Record<string, string>) =>
      `${key} ${values.target} ${values.runs}`) as never;
  assertEquals(
    workerUpdateText(waiting, withRuns),
    "machines.worker.update.waiting_for_idle_runs 1.1.0 run-1, run-2",
  );
  waiting.workerUpdate = { ...waiting.workerUpdate!, detail: null };
  assertEquals(
    workerUpdateText(waiting, withRuns),
    "machines.worker.update.waiting_for_idle 1.1.0 ",
  );
});

test("a release that failed its integrity check reads differently from one that would not start", () => {
  assertEquals(
    workerUpdateText(
      row("integrity"),
      translate,
    ),
    "machines.worker.update.rolled_back_integrity 1.1.0 1.0.0",
  );
  assertEquals(
    workerUpdateText(row("start_failed"), translate),
    "machines.worker.update.rolled_back 1.1.0 1.0.0",
  );
});
