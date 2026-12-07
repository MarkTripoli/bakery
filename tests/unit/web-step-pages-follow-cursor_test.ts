import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { BakeryApiClient } from "../../apps/web/src/api/client.ts";
import {
  allRunStepsQueryOptions,
  archivedStepOutputQueryOptions,
} from "../../apps/web/src/api/query.ts";

const scope = { sessionGeneration: 1, organizationId: "org-a" };

const cursorAfter = (page: number, last: number): string | null =>
  page < last ? `page-${page + 1}` : null;

const pageOf = (cursor: string | undefined): number =>
  cursor === undefined ? 0 : Number(cursor.slice("page-".length));

test("archived step output reads every stream page", async () => {
  const listedCursors: (string | undefined)[] = [];
  const readStreams: string[] = [];
  const client: Pick<BakeryApiClient, "output"> = {
    output: {
      attempts: () => Promise.reject(new Error("unused")),
      socketUrl: () => "",
      list: (_organizationId, input) => {
        listedCursors.push(input.cursor);
        const page = pageOf(input.cursor);
        return Promise.resolve({
          ok: true as const,
          data: {
            items: [{ streamId: `stream-${page}`, closed: true }],
            nextCursor: cursorAfter(page, 2),
          },
        } as never);
      },
      read: (_organizationId, streamId) => {
        readStreams.push(streamId);
        return Promise.resolve({
          ok: true as const,
          data: { streamId } as never,
        });
      },
    },
  };
  const query = archivedStepOutputQueryOptions(
    client,
    scope,
    "task-a",
    "step-a",
  );
  const reads = await query.queryFn!(
    { signal: new AbortController().signal } as never,
  );
  assertEquals(listedCursors, [undefined, "page-1", "page-2"]);
  assertEquals(readStreams, ["stream-0", "stream-1", "stream-2"]);
  assertEquals(reads.length, 3);
});

test("all run steps follows the cursor until it ends", async () => {
  const cursors: (string | undefined)[] = [];
  const client: Pick<BakeryApiClient, "listRunSteps"> = {
    listRunSteps: (input) => {
      cursors.push(input.cursor);
      const page = pageOf(input.cursor);
      return Promise.resolve({
        ok: true as const,
        data: {
          items: [{ id: `step-${page}`, runId: "run-a", stepKey: "brief" }],
          nextCursor: cursorAfter(page, 3),
        },
      } as never);
    },
  };
  const query = allRunStepsQueryOptions(client, scope, "run-a");
  const result = await query.queryFn!(
    { signal: new AbortController().signal } as never,
  );
  assertEquals(cursors, [undefined, "page-1", "page-2", "page-3"]);
  assertEquals(result.items.map((step) => step.id), [
    "step-0",
    "step-1",
    "step-2",
    "step-3",
  ]);
  assertEquals(result.nextCursor, null);
});
