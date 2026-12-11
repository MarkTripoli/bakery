import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

test("fetch sends a stream body to a local server without a duplex option", async () => {
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    outgoing.end(Buffer.concat(chunks));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: "POST",
      body: streamOf("over the wire"),
    });
    assertEquals(await response.text(), "over the wire");
  } finally {
    server.close();
  }
});
