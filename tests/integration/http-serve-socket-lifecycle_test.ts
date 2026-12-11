import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { connect, type Socket } from "node:net";
import {
  serve,
  upgradeWebSocket,
} from "../../apps/server/src/platform/http-serve.ts";

const HANDSHAKE_KEY = "dGhlIHNhbXBsZSBub25jZQ==";

function within<T>(promise: Promise<T>, ms: number): Promise<T | "timed out"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timed out">((resolve) => {
    timer = setTimeout(() => resolve("timed out"), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function rawUpgrade(port: number, headers: readonly string[]): Socket {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => undefined);
  socket.on("data", () => undefined);
  socket.write(
    [
      "GET / HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      ...headers,
      "",
      "",
    ].join("\r\n"),
  );
  return socket;
}

function closedSocket(socket: WebSocket): Promise<CloseEvent> {
  return new Promise((resolve) => {
    socket.addEventListener("close", (event) => resolve(event as CloseEvent));
  });
}

test("a response the server cannot write drops the connection instead of crashing", async () => {
  const server = await serve(
    { hostname: "127.0.0.1", port: 0 },
    () =>
      ({
        status: 99,
        statusText: "",
        headers: new Headers(),
        body: null,
      }) as unknown as Response,
  );
  try {
    const outcome = await fetch(`http://127.0.0.1:${server.port}/`).then(
      async (response) => {
        await response.body?.cancel();
        return "answered";
      },
      () => "dropped",
    );
    assertEquals(outcome, "dropped");
  } finally {
    await server.shutdown();
  }
});

test("a handshake the socket library refuses closes the app's socket", async () => {
  let accepted: WebSocket | undefined;
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { socket, response } = upgradeWebSocket(request);
    accepted = socket;
    return response;
  });
  const client = rawUpgrade(server.port, ["Sec-WebSocket-Version: 13"]);
  try {
    const waitForSocket = async () => {
      while (accepted === undefined) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return accepted;
    };
    const socket = await within(waitForSocket(), 2_000);
    assert(socket !== "timed out", "the app was asked to upgrade");
    const closed = await within(
      socket.readyState === socket.CLOSED
        ? Promise.resolve({ code: 1006 } as CloseEvent)
        : closedSocket(socket),
      2_000,
    );
    assert(closed !== "timed out", "the socket never left CONNECTING");
    assertEquals(closed.code, 1006);
    assertEquals(socket.readyState, socket.CLOSED);
  } finally {
    client.destroy();
    await server.shutdown();
  }
});

test("shutdown closes open sockets instead of waiting for the peer", async () => {
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { response } = upgradeWebSocket(request);
    return response;
  });
  const client = new WebSocket(`ws://127.0.0.1:${server.port}/`);
  await new Promise((resolve, reject) => {
    client.onopen = resolve;
    client.onerror = () => reject(new Error("handshake failed"));
  });
  const clientClosed = closedSocket(client);
  const stopped = await within(
    server.shutdown().then(() => "stopped" as const),
    3_000,
  );
  assertEquals(stopped, "stopped");
  assertEquals((await clientClosed).code, 1001);
});

test("a peer that stops answering pings is dropped after one idle timeout", async () => {
  let opened = 0;
  let closedAt: Promise<number> | undefined;
  const server = await serve({ hostname: "127.0.0.1", port: 0 }, (request) => {
    const { socket, response } = upgradeWebSocket(request, { idleTimeout: 1 });
    socket.onopen = () => {
      opened = performance.now();
    };
    closedAt = closedSocket(socket).then(() => performance.now());
    return response;
  });
  const client = rawUpgrade(server.port, [
    "Sec-WebSocket-Version: 13",
    `Sec-WebSocket-Key: ${HANDSHAKE_KEY}`,
  ]);
  try {
    while (closedAt === undefined) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const closed = await within(closedAt, 3_000);
    assert(closed !== "timed out", "the silent peer was never dropped");
    const elapsed = closed - opened;
    assert(elapsed < 1_600, `dropped after ${Math.round(elapsed)} ms`);
  } finally {
    client.destroy();
    await server.shutdown();
  }
});

test("a client that resets a refused upgrade leaves the server answering", async () => {
  const server = await serve(
    { hostname: "127.0.0.1", port: 0 },
    (request) =>
      request.headers.get("upgrade") === "websocket"
        ? new Response(null, { status: 403 })
        : new Response("up"),
  );
  try {
    const client = rawUpgrade(server.port, ["Sec-WebSocket-Version: 13"]);
    const answered = new Promise<void>((resolve) =>
      client.once("data", () => resolve())
    );
    assert(await within(answered, 2000) !== "timed out");
    client.resetAndDestroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const response = await fetch(`http://127.0.0.1:${server.port}/`);
    assertEquals(await response.text(), "up");
  } finally {
    await server.shutdown();
  }
});

test("a client that resets in the middle of a request body leaves the server answering", async () => {
  const server = await serve(
    { hostname: "127.0.0.1", port: 0 },
    async (request) => {
      if (request.method === "POST") {
        await request.arrayBuffer().catch(() => undefined);
        return new Response("read");
      }
      return new Response("up");
    },
  );
  try {
    const client = connect(server.port, "127.0.0.1");
    client.on("error", () => undefined);
    await new Promise<void>((resolve) =>
      client.once("connect", () => resolve())
    );
    client.write(
      [
        "POST / HTTP/1.1",
        `Host: 127.0.0.1:${server.port}`,
        "Content-Length: 100000",
        "",
        "partial",
      ].join("\r\n"),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    client.resetAndDestroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const response = await fetch(`http://127.0.0.1:${server.port}/`);
    assertEquals(await response.text(), "up");
  } finally {
    await server.shutdown();
  }
});
