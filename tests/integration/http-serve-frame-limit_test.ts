import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  FRAME_TOO_LARGE_REASON,
  serve,
  upgradeWebSocket,
  WEBSOCKET_MAX_PAYLOAD_BYTES,
} from "../../apps/server/src/platform/http-serve.ts";
import { BINARY_HEADER_BYTES } from "../../apps/server/src/modules/knowledge/collaboration-socket.ts";
import { DRAFT_LIMITS } from "../../apps/server/src/modules/knowledge/drafts.ts";

test("the socket frame limit is the largest collaboration frame", () => {
  assertEquals(
    WEBSOCKET_MAX_PAYLOAD_BYTES,
    BINARY_HEADER_BYTES + DRAFT_LIMITS.updateBytes,
  );
});

test("a frame over the limit closes the socket with the Bakery reason", async () => {
  const received: number[] = [];
  let serverClose: { code: number; reason: string } | undefined;
  let serverClosed!: () => void;
  const closedOnServer = new Promise<void>((resolve) => serverClosed = resolve);
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { socket, response } = upgradeWebSocket(request);
    socket.binaryType = "arraybuffer";
    socket.onmessage = (event) =>
      received.push((event.data as ArrayBuffer).byteLength);
    socket.onclose = (event) => {
      serverClose = { code: event.code, reason: event.reason };
      serverClosed();
    };
    return response;
  });
  try {
    const client = new WebSocket(`ws://127.0.0.1:${server.port}/`);
    await new Promise((resolve, reject) => {
      client.onopen = resolve;
      client.onerror = reject;
    });
    const clientClosed = new Promise<CloseEvent>((resolve) =>
      client.onclose = resolve
    );
    client.send(new Uint8Array(WEBSOCKET_MAX_PAYLOAD_BYTES));
    client.send(new Uint8Array(WEBSOCKET_MAX_PAYLOAD_BYTES + 1));
    const closed = await clientClosed;
    await closedOnServer;
    assertEquals(received, [WEBSOCKET_MAX_PAYLOAD_BYTES]);
    assertEquals(closed.code, 1009);
    assertEquals(serverClose, { code: 1009, reason: FRAME_TOO_LARGE_REASON });
  } finally {
    await server.shutdown();
  }
});
