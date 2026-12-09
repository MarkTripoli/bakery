import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { WorkerResponse } from "../../apps/web/src/api/client.ts";
import { workerUpdateText } from "../../apps/web/src/pages/machine-worker-version.ts";

const translate =
  ((key: string, values: Record<string, string>) =>
    `${key} ${values.target} ${values.version}`) as never;

function row(
  detail: string | null,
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
      detail,
      reportedAt: "2026-12-08T00:00:00.000Z",
    },
  };
}

test("a release that failed its integrity check reads differently from one that would not start", () => {
  assertEquals(
    workerUpdateText(
      row("The new release failed its integrity check"),
      translate,
    ),
    "machines.worker.update.rolled_back_integrity 1.1.0 1.0.0",
  );
  assertEquals(
    workerUpdateText(row("The new release would not start"), translate),
    "machines.worker.update.rolled_back 1.1.0 1.0.0",
  );
});
