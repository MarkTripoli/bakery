import { assertEquals } from "@std/assert";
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

Deno.test("the socket answers with the subprotocol the app chose, not the first one offered", async () => {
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

Deno.test("with no subprotocol chosen the socket keeps answering the first one offered", async () => {
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { response } = upgradeWebSocket(request);
    return response;
  });
  try {
    const { protocol, socket } = await openWith(server.port, [
      "first",
      "second",
    ]);
    socket.close();
    assertEquals(protocol, "first");
  } finally {
    await server.shutdown();
  }
});
