import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { connect } from "node:net";
import {
  KEEP_ALIVE_TIMEOUT_MS,
  serve,
} from "../../apps/server/src/platform/http-serve.ts";

const NODE_DEFAULT_KEEP_ALIVE_MS = 5_000;
const IDLE_PAST_THE_DEFAULT_MS = NODE_DEFAULT_KEEP_ALIVE_MS + 1_500;

test("the server keeps an idle connection past the Node default so a reused one is not reset", async () => {
  assert(KEEP_ALIVE_TIMEOUT_MS > NODE_DEFAULT_KEEP_ALIVE_MS);
  const server = await serve(
    { hostname: "127.0.0.1", port: 0 },
    () => new Response("ok"),
  );
  const socket = connect({ host: "127.0.0.1", port: server.port });
  const chunks: string[] = [];
  let closed = false;
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => chunks.push(chunk));
  socket.on("close", () => {
    closed = true;
  });
  const request =
    "GET / HTTP/1.1\r\nhost: localhost\r\nconnection: keep-alive\r\n\r\n";
  const answered = async (count: number) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const seen = chunks.join("").split("HTTP/1.1 200").length - 1;
      if (seen >= count) return seen;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return chunks.join("").split("HTTP/1.1 200").length - 1;
  };
  try {
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    socket.write(request);
    assertEquals(await answered(1), 1);
    await new Promise((resolve) =>
      setTimeout(resolve, IDLE_PAST_THE_DEFAULT_MS)
    );
    assertEquals(closed, false);
    socket.write(request);
    assertEquals(await answered(2), 2);
  } finally {
    socket.destroy();
    await server.shutdown();
  }
});
