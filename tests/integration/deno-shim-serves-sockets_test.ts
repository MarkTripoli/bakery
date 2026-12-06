import { assert, assertEquals } from "@std/assert";

Deno.test("Deno.serve answers a request and reports the address it bound", async () => {
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    async (request, info) => {
      const body = await request.text();
      return new Response(
        JSON.stringify({
          body,
          method: request.method,
          peer: info.remoteAddr.hostname,
        }),
        { status: 201, headers: { "set-cookie": "a=1" } },
      );
    },
  );
  try {
    const port = (server.addr as Deno.NetAddr).port;
    assert(port > 0);
    const response = await fetch("http://127.0.0.1:" + port + "/x", {
      method: "POST",
      body: "hello",
    });
    assertEquals(response.status, 201);
    assertEquals(response.headers.get("set-cookie"), "a=1");
    assertEquals(await response.json(), {
      body: "hello",
      method: "POST",
      peer: "127.0.0.1",
    });
  } finally {
    await server.shutdown();
  }
  await server.finished;
});

Deno.test("Deno.serve turns a throwing handler into a 500", async () => {
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    () => {
      throw new Error("nope");
    },
  );
  try {
    const response = await fetch(
      "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
    );
    assertEquals(response.status, 500);
    await response.body?.cancel();
  } finally {
    await server.shutdown();
  }
});

Deno.test("Deno.upgradeWebSocket pairs with a client and echoes both ways", async () => {
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    (request) => {
      const { socket, response } = Deno.upgradeWebSocket(request);
      socket.onmessage = (event) => socket.send("echo:" + event.data);
      return response;
    },
  );
  try {
    const client = new WebSocket(
      "ws://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
    );
    const reply = await new Promise<string>((resolve, reject) => {
      client.onopen = () => client.send("ping");
      client.onmessage = (event) => resolve(String(event.data));
      client.onerror = () => reject(new Error("socket error"));
    });
    assertEquals(reply, "echo:ping");
    client.close();
  } finally {
    await server.shutdown();
  }
});

Deno.test("Deno.listen accepts a Deno.connect and moves bytes in both directions", async () => {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  try {
    const port = (listener.addr as Deno.NetAddr).port;
    const accepting = listener.accept();
    const client = await Deno.connect({ hostname: "127.0.0.1", port });
    const peer = await accepting;
    await client.write(new TextEncoder().encode("abc"));
    const buffer = new Uint8Array(8);
    assertEquals(await peer.read(buffer), 3);
    assertEquals(new TextDecoder().decode(buffer.subarray(0, 3)), "abc");
    peer.close();
    assertEquals(await client.read(buffer), null);
    client.close();
  } finally {
    listener.close();
  }
});

Deno.test("a closed listener ends its connection iterator", async () => {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const seen: number[] = [];
  const iterating = (async () => {
    for await (const _connection of listener) seen.push(1);
  })();
  listener.close();
  await iterating;
  assertEquals(seen, []);
});

Deno.test("Deno.upgradeWebSocket answers the subprotocol the app chose", async () => {
  const server = Deno.serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    (request) => {
      const { response } = Deno.upgradeWebSocket(request, {
        protocol: "second",
      });
      return response;
    },
  );
  try {
    const client = new WebSocket(
      "ws://127.0.0.1:" + (server.addr as Deno.NetAddr).port,
      ["first", "second"],
    );
    const protocol = await new Promise<string>((resolve, reject) => {
      client.onopen = () => resolve(client.protocol);
      client.onerror = () => reject(new Error("socket error"));
    });
    client.close();
    assertEquals(protocol, "second");
  } finally {
    await server.shutdown();
  }
});
