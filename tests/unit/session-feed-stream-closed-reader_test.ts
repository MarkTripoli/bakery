import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  openSessionFeedStream,
  sessionFeedStreamTiming,
} from "../../apps/server/src/modules/execution/session-feed-stream.ts";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type StreamOptions = Parameters<typeof openSessionFeedStream>[0];

function feedContext(): StreamOptions["context"] {
  const raw = new Request("http://bakery.test/v1/sessions/s/feed/stream");
  return {
    req: { raw, param: () => ({ id: "s" }), header: () => undefined },
    get: () => undefined,
    env: undefined,
  } as unknown as StreamOptions["context"];
}

test("a reader that closes the session feed stops the reads and reports no problem", async () => {
  let reads = 0;
  const registry = {
    execute: () => Promise.resolve({ items: [{ sequence: String(++reads) }] }),
  } as unknown as StreamOptions["registry"];
  const reported: string[] = [];
  const original = console.error;
  console.error = (...line: unknown[]) => {
    reported.push(line.join(" "));
  };
  try {
    const response = await openSessionFeedStream({
      registry,
      context: feedContext(),
      publicBaseUrl: "http://bakery.test",
    });
    const reader = response.body!.getReader();
    assert((await reader.read()).value !== undefined);
    await reader.cancel();
    await pause(sessionFeedStreamTiming.pollMs * 2 + 200);
    assertEquals(reported, []);
    assertEquals(reads, 1);
  } finally {
    console.error = original;
  }
});
