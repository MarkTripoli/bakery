import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { QueryClient } from "../../apps/web/node_modules/@tanstack/react-query/build/modern/index.js";
import type { ApiFailure } from "../../apps/web/src/api/client.ts";
import {
  runMediaQueryOptions,
  taskTargetQueryOptions,
} from "../../apps/web/src/api/query.ts";

const scope = {
  sessionGeneration: 7,
  organizationId: "00000000-0000-4000-8000-000000000003",
} as never;

const noMedia: ApiFailure = {
  kind: "problem",
  problem: {
    type: "about:blank",
    title: "State conflict",
    status: 409,
    code: "STATE_CONFLICT",
    retryable: false,
    reason: "run_has_no_media_stages",
  },
} as ApiFailure;

const notFound: ApiFailure = {
  kind: "problem",
  problem: {
    type: "about:blank",
    title: "Not found",
    status: 404,
    code: "RESOURCE_NOT_FOUND",
    retryable: false,
  },
} as ApiFailure;

async function settle(read: () => Promise<unknown>) {
  await read().catch(() => undefined);
}

test("a run known to have no media is never read again (#442 F4)", async () => {
  let reads = 0;
  const client = {
    readRunMedia: () => {
      reads += 1;
      return Promise.resolve({ ok: false as const, error: noMedia });
    },
  };
  const runId = "00000000-0000-4000-8000-000000000020";
  const first = new QueryClient();
  const options = runMediaQueryOptions(client as never, scope, runId);
  await settle(() => first.fetchQuery({ ...options, retry: false }));
  await settle(() =>
    first.fetchQuery({ ...options, retry: false, staleTime: 0 })
  );
  await first.invalidateQueries({ queryKey: ["protected"] });
  const remounted = new QueryClient();
  await settle(() => remounted.fetchQuery({ ...options, retry: false }));
  assertEquals(reads, 1);
});

test("a task known to have no target is never read again (#442 F4)", async () => {
  let reads = 0;
  const client = {
    taskTargets: {
      read: () => {
        reads += 1;
        return Promise.resolve({ ok: false as const, error: notFound });
      },
    },
  };
  const taskId = "00000000-0000-4000-8000-000000000012";
  const first = new QueryClient();
  const options = taskTargetQueryOptions(client as never, scope, taskId);
  assertEquals(await first.fetchQuery(options), null);
  assertEquals(await first.fetchQuery({ ...options, staleTime: 0 }), null);
  const remounted = new QueryClient();
  assertEquals(await remounted.fetchQuery(options), null);
  assertEquals(reads, 1);
});
