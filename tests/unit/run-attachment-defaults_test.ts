import { test } from "node:test";
import type { PgTransactionClient } from "@bakery/persistence";
import {
  fitDefaultAttachments,
  requestedAttachmentIds,
  type RunAttachment,
} from "../../apps/server/src/modules/work/run-input-pins.ts";
import { assertEquals } from "../helpers/assert.ts";

const megabyte = 1_048_576;

function taskWithAttachment(versionId: string) {
  let reads = 0;
  const transaction = {
    query: () => {
      reads++;
      return Promise.resolve({ rows: [{ id: versionId }] });
    },
  } as unknown as PgTransactionClient;
  return { transaction, reads: () => reads };
}

function file(versionId: string, sizeBytes: number): RunAttachment {
  return { versionId, artifactId: versionId, sha256: "", sizeBytes };
}

const versionIds = (files: readonly RunAttachment[]) =>
  files.map((item) => item.versionId);

test("a run start that names no attachments reads the task's (#2352)", async () => {
  const task = taskWithAttachment("attached");
  const run = { organizationId: "organization", taskId: "task" };

  assertEquals(
    await requestedAttachmentIds(task.transaction, {
      ...run,
      named: undefined,
    }),
    ["attached"],
  );
  assertEquals(
    await requestedAttachmentIds(task.transaction, { ...run, named: [] }),
    [],
  );
  assertEquals(task.reads(), 1);
});

test("defaulted attachments stop at ten files", () => {
  const defaults = Array.from(
    { length: 11 },
    (_, index) => file(`file-${index}`, 1),
  );

  assertEquals(
    versionIds(fitDefaultAttachments([], defaults)),
    versionIds(defaults.slice(0, 10)),
  );
});

test("defaulted attachments stay within the whole-read total", () => {
  const taken = [file("target", 8 * megabyte)];
  const fitted = fitDefaultAttachments(taken, [
    file("target", 8 * megabyte),
    file("first", 8 * megabyte),
    file("second", 8 * megabyte),
    file("third", 7 * megabyte),
    file("over", 2 * megabyte),
    file("ranged", 9 * megabyte),
    file("last", megabyte),
  ]);

  assertEquals(versionIds(fitted), [
    "first",
    "second",
    "third",
    "ranged",
    "last",
  ]);
});
