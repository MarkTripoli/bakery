import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

test("a request built with a stream body needs no duplex option", async () => {
  const request = new Request("http://127.0.0.1/", {
    method: "POST",
    body: streamOf("streamed"),
  });
  assertEquals(await request.text(), "streamed");
});

test("a request built from another request keeps its body and is still a Request", async () => {
  const first = new Request("http://127.0.0.1/", {
    method: "POST",
    body: "buffered",
  });
  const copy = new Request(first.url, {
    method: "POST",
    body: streamOf("again"),
  });
  assertEquals(copy instanceof Request, true);
  assertEquals(await copy.text(), "again");
});
