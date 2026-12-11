import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { Buffer } from "node:buffer";
import { connect } from "node:net";
import {
  serve,
  upgradeWebSocket,
} from "../../apps/server/src/platform/http-serve.ts";

function openWith(
  port: number,
  offered: string[],
): Promise<{ protocol: string; socket: WebSocket }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, offered);
    socket.onopen = () => resolve({ protocol: socket.protocol, socket });
    socket.onerror = () => reject(new Error("handshake failed"));
  });
}

test("the socket answers with the subprotocol the app chose, not the first one offered", async () => {
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { response } = upgradeWebSocket(request, { protocol: "second" });
    return response;
  });
  try {
    const { protocol, socket } = await openWith(server.port, [
      "first",
      "second",
    ]);
    socket.close();
    assertEquals(protocol, "second");
  } finally {
    await server.shutdown();
  }
});

test("with no subprotocol chosen the socket answers none of the ones offered", async () => {
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { response } = upgradeWebSocket(request);
    return response;
  });
  const client = connect(server.port, "127.0.0.1");
  try {
    const head = await new Promise<string>((resolve, reject) => {
      let received = "";
      client.on("error", reject);
      client.on("data", (chunk: Buffer) => {
        received += chunk.toString("latin1");
        const end = received.indexOf("\r\n\r\n");
        if (end !== -1) resolve(received.slice(0, end));
      });
      client.write(
        [
          "GET / HTTP/1.1",
          `Host: 127.0.0.1:${server.port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Protocol: first, second",
          "",
          "",
        ].join("\r\n"),
      );
    });
    assertEquals(head.split("\r\n")[0], "HTTP/1.1 101 Switching Protocols");
    assertEquals(/^sec-websocket-protocol:/im.test(head), false, head);
  } finally {
    client.destroy();
    await server.shutdown();
  }
});
