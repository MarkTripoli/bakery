import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  decodeTunnelData,
  encodeTunnelData,
  TUNNEL_BODY,
  TUNNEL_CHUNK_BYTES,
  TUNNEL_MORE,
  TUNNEL_SOCKET_TEXT,
} from "../../packages/contracts/src/preview-tunnel.ts";
import {
  PreviewTunnel,
  PreviewTunnels,
} from "../../apps/server/src/modules/knowledge/previews/tunnel.ts";

type Sent = string | Uint8Array;

function fakeWorker() {
  const sent: Sent[] = [];
  let closed: { code: number; reason: string } | null = null;
  const tunnel = new PreviewTunnel("attempt-1", {
    send: (data) => sent.push(data),
    close: (code, reason) => {
      closed = { code, reason };
    },
    bufferedAmount: 0,
  });
  const controls = () =>
    sent.filter((frame): frame is string => typeof frame === "string").map(
      (frame) => JSON.parse(frame) as Record<string, unknown>,
    );
  return { tunnel, sent, controls, closed: () => closed };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a request crosses the tunnel and the worker's answer streams back", async () => {
  const worker = fakeWorker();
  const answer = worker.tunnel.fetch({
    method: "POST",
    path: "/notes?x=1",
    headers: new Headers({ "content-type": "text/plain" }),
    body: new Response("hello").body,
    signal: new AbortController().signal,
  });
  await tick();
  await tick();
  const [open, end] = worker.controls();
  assertEquals(open?.t, "http");
  assertEquals(open?.path, "/notes?x=1");
  assertEquals(open?.method, "POST");
  assertEquals(end, { t: "end", id: open?.id });
  const body = worker.sent.find((frame) => typeof frame !== "string");
  const decoded = decodeTunnelData(body as Uint8Array);
  assertEquals(decoded?.kind, TUNNEL_BODY);
  assertEquals(new TextDecoder().decode(decoded?.payload), "hello");

  const id = open?.id as number;
  assertEquals(
    worker.tunnel.receive(JSON.stringify({
      t: "head",
      id,
      status: 200,
      headers: [["content-type", "text/html"], ["set-cookie", "a=1"], [
        "set-cookie",
        "b=2",
      ]],
    })),
    true,
  );
  worker.tunnel.receive(
    encodeTunnelData(TUNNEL_BODY, id, new TextEncoder().encode("<h1>ok")),
  );
  worker.tunnel.receive(JSON.stringify({ t: "end", id }));
  const response = await answer;
  assertEquals(response.status, 200);
  assertEquals(response.headers.getSetCookie(), ["a=1", "b=2"]);
  assertEquals(await response.text(), "<h1>ok");
});

test("the worker cannot answer with a frame the tunnel did not ask for", () => {
  const worker = fakeWorker();
  assertEquals(worker.tunnel.receive("not json"), false);
  assertEquals(worker.tunnel.receive(JSON.stringify({ t: "head" })), false);
  assertEquals(worker.tunnel.receive(new Uint8Array([9, 0, 0, 0, 1])), true);
  const answer = worker.tunnel.fetch({
    method: "GET",
    path: "/",
    headers: new Headers(),
    body: null,
    signal: new AbortController().signal,
  });
  void answer.catch(() => undefined);
  const id = worker.controls()[0]?.id;
  assertEquals(
    worker.tunnel.receive(
      JSON.stringify({ t: "head", id, status: 101, headers: [] }),
    ),
    false,
  );
  assertEquals(
    worker.tunnel.receive(JSON.stringify({ t: "open", id, protocol: "" })),
    false,
  );
});

test("an aborted request tells the worker and fails the caller", async () => {
  const worker = fakeWorker();
  const abort = new AbortController();
  const answer = worker.tunnel.fetch({
    method: "GET",
    path: "/slow",
    headers: new Headers(),
    body: null,
    signal: abort.signal,
  });
  abort.abort();
  let failed = false;
  await answer.catch(() => {
    failed = true;
  });
  assertEquals(failed, true);
  assertEquals(worker.controls().at(-1)?.t, "abort");
});

test("a socket opens, carries text both ways and closes through the tunnel", () => {
  const worker = fakeWorker();
  const socket = worker.tunnel.openSocket("/hmr", new Headers(), ["vite-hmr"]);
  if (socket === null) throw new Error("no socket");
  const events: string[] = [];
  socket.onopen = () => events.push("open");
  socket.onmessage = (event) => events.push(`message:${event.data}`);
  socket.onclose = (event) => events.push(`close:${event.code}`);
  const request = worker.controls()[0]!;
  assertEquals(request.t, "socket");
  assertEquals(request.protocols, ["vite-hmr"]);
  const id = request.id as number;
  worker.tunnel.receive(
    JSON.stringify({ t: "open", id, protocol: "vite-hmr" }),
  );
  assertEquals(socket.protocol, "vite-hmr");
  worker.tunnel.receive(
    encodeTunnelData(
      TUNNEL_SOCKET_TEXT,
      id,
      new TextEncoder().encode("connected"),
    ),
  );
  socket.send("ping");
  const ping = decodeTunnelData(worker.sent.at(-1) as Uint8Array);
  assertEquals(ping?.kind, TUNNEL_SOCKET_TEXT);
  worker.tunnel.receive(
    JSON.stringify({ t: "close", id, code: 1000, reason: "" }),
  );
  assertEquals(events, ["open", "message:connected", "close:1000"]);
});

test("a newer tunnel for the attempt replaces the older one", () => {
  const tunnels = new PreviewTunnels();
  const first = fakeWorker();
  const second = fakeWorker();
  tunnels.attach(first.tunnel);
  tunnels.attach(second.tunnel);
  assertEquals(tunnels.get("attempt-1"), second.tunnel);
  assertEquals(first.closed()?.reason, "replaced");
  tunnels.detach(first.tunnel);
  assertEquals(tunnels.get("attempt-1"), second.tunnel);
  second.tunnel.close();
  assertEquals(tunnels.get("attempt-1"), undefined);
});

test("a socket message larger than one frame is split and joined again", () => {
  const worker = fakeWorker();
  const socket = worker.tunnel.openSocket("/", new Headers(), []);
  if (socket === null) throw new Error("no socket");
  const received: string[] = [];
  socket.onmessage = (event) => received.push(event.data as string);
  const id = worker.controls()[0]!.id as number;
  worker.tunnel.receive(JSON.stringify({ t: "open", id, protocol: "" }));
  const big = "x".repeat(TUNNEL_CHUNK_BYTES * 2 + 10);
  socket.send(big);
  const frames = worker.sent.filter((frame) => typeof frame !== "string")
    .map((frame) => decodeTunnelData(frame as Uint8Array)!);
  assertEquals(frames.map((frame) => (frame.kind & TUNNEL_MORE) !== 0), [
    true,
    true,
    false,
  ]);
  for (const frame of frames) {
    worker.tunnel.receive(encodeTunnelData(frame.kind, id, frame.payload));
  }
  assertEquals(received, [big]);
});

test("a response the browser does not read is cut off instead of piling up", async () => {
  const worker = fakeWorker();
  const answer = worker.tunnel.fetch({
    method: "GET",
    path: "/big",
    headers: new Headers(),
    body: null,
    signal: new AbortController().signal,
  });
  const id = worker.controls()[0]!.id as number;
  worker.tunnel.receive(
    JSON.stringify({ t: "head", id, status: 200, headers: [] }),
  );
  await answer;
  const chunk = new Uint8Array(TUNNEL_CHUNK_BYTES);
  for (let sent = 0; sent < 140; sent++) {
    worker.tunnel.receive(encodeTunnelData(TUNNEL_BODY, id, chunk));
  }
  assertEquals(worker.controls().at(-1), { t: "abort", id });
});

test("a message cannot change from binary to text halfway", () => {
  const worker = fakeWorker();
  const socket = worker.tunnel.openSocket("/", new Headers(), []);
  if (socket === null) throw new Error("no socket");
  const events: string[] = [];
  socket.onmessage = () => events.push("message");
  socket.onclose = (event) => events.push(`close:${event.code}`);
  const id = worker.controls()[0]!.id as number;
  worker.tunnel.receive(JSON.stringify({ t: "open", id, protocol: "" }));
  worker.tunnel.receive(
    encodeTunnelData(1 | TUNNEL_MORE, id, new Uint8Array([1, 2])),
  );
  worker.tunnel.receive(
    encodeTunnelData(TUNNEL_SOCKET_TEXT, id, new TextEncoder().encode("x")),
  );
  assertEquals(events, ["close:1009"]);
});

test("a message that arrives before the proxy listens is kept, in order", () => {
  const worker = fakeWorker();
  const socket = worker.tunnel.openSocket("/", new Headers(), []);
  if (socket === null) throw new Error("no socket");
  const id = worker.controls()[0]!.id as number;
  worker.tunnel.receive(JSON.stringify({ t: "open", id, protocol: "" }));
  const encoder = new TextEncoder();
  worker.tunnel.receive(
    encodeTunnelData(TUNNEL_SOCKET_TEXT, id, encoder.encode("hello-1")),
  );
  worker.tunnel.receive(
    encodeTunnelData(TUNNEL_SOCKET_TEXT, id, encoder.encode("hello-2")),
  );
  const got: unknown[] = [];
  socket.onmessage = (event) => got.push(event.data);
  assertEquals(got, ["hello-1", "hello-2"]);
});
