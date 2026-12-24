import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { assertEquals } from "../helpers/assert.ts";
import { isWorkerBehind } from "../../apps/server/src/modules/execution/worker-behind.ts";
import { workerVersionDescription } from "../../apps/web/src/pages/machine-worker-version.ts";

test("a worker is behind when its version differs from the server's build or is missing", () => {
  assertEquals(isWorkerBehind("1.0.0", "1.1.0"), true);
  assertEquals(isWorkerBehind(null, "1.1.0"), true);
  assertEquals(isWorkerBehind("1.1.0", "1.1.0"), false);
  assertEquals(isWorkerBehind("1.0.0", null), false);
  assertEquals(isWorkerBehind(null, null), false);
});

test("the machine page says a behind worker gets no new work, even with no known versions", async () => {
  const english = JSON.parse(
    await readFile(
      new URL("../../packages/i18n/locales/en.json", import.meta.url),
      "utf8",
    ),
  ) as Record<string, string>;
  const translate =
    ((key: string, values: Record<string, string> = {}) =>
      english[key].replace(
        /\{(\w+)\}/g,
        (_, name: string) => values[name],
      )) as never;
  const reason = "Behind the server: gets no new work until it is updated";
  const row = {
    workerVersion: "1.0.0",
    serverWorkerVersion: "1.1.0",
    workerUpdate: {
      state: "needs_update" as const,
      targetVersion: "1.1.0",
      detail: null,
      reason: null,
      reportedAt: "2026-12-22T00:00:00.000Z",
    },
  };
  assertEquals(
    workerVersionDescription(row, translate),
    `Worker 1.0.0 · ${reason}`,
  );
  assertEquals(
    workerVersionDescription(
      { ...row, serverWorkerVersion: null },
      translate,
    ),
    `Worker 1.0.0 · ${reason}`,
  );
  assertEquals(
    workerVersionDescription({ ...row, workerVersion: null }, translate),
    reason,
  );
});
