import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  decodeTunnelData,
  encodeTunnelData,
  TUNNEL_BODY,
  TUNNEL_CHUNK_BYTES,
  TUNNEL_MAX_MESSAGE_BYTES,
  TUNNEL_MORE,
  TUNNEL_SOCKET_BINARY,
} from "../../packages/contracts/src/preview-tunnel.ts";
import {
  openPreviewTunnel,
  previewTunnelUrl,
} from "../../apps/worker/src/preview-tunnel.ts";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static made: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  protocol = "";
  bufferedAmount = 0;
  readonly sent: (string | Uint8Array)[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string, readonly init?: unknown) {
    FakeSocket.made.push(this);
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  deliver(data: unknown) {
    this.onmessage?.({ data });
  }

  send(data: string | Uint8Array) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const lease = {
  leaseToken: "lease-token",
  fence: "3",
  workerSessionId: "session-1",
  workerSessionGeneration: "2",
};

async function connected(
  fetcher: typeof fetch,
  upstreamHeaders?: Readonly<Record<string, string>>,
) {
  FakeSocket.made = [];
  const opening = openPreviewTunnel({
    baseUrl: "https://bakery.example/",
    credential: "worker-secret",
    protocolVersion: "2",
    attemptId: "attempt 1",
    lease,
    port: 5173,
    ...(upstreamHeaders === undefined ? {} : { upstreamHeaders }),
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    fetch: fetcher,
  });
  const wire = FakeSocket.made[0]!;
  wire.open();
  wire.deliver('{"t":"ready"}');
  const tunnel = await opening;
  return { wire, tunnel };
}

function controls(wire: FakeSocket) {
  return wire.sent.filter((item): item is string => typeof item === "string")
    .map((item) => JSON.parse(item) as Record<string, unknown>);
}

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

test("the tunnel URL is the attempt's tunnel route on the server's own scheme", () => {
  assertEquals(
    previewTunnelUrl("https://bakery.example/", "attempt 1"),
    "wss://bakery.example/v1/worker/attempts/attempt%201/previews/tunnel",
  );
  assertEquals(
    previewTunnelUrl("http://127.0.0.1:8000", "a"),
    "ws://127.0.0.1:8000/v1/worker/attempts/a/previews/tunnel",
  );
});

test("the first frame proves the lease and the tunnel opens only on ready", async () => {
  const { wire } = await connected(fetch);
  assertEquals(JSON.parse(wire.sent[0] as string), {
    t: "hello",
    authorization: "Bearer worker-secret",
    protocolVersion: "2",
    ...lease,
  });
  wire.close();
});

test("a refused tunnel rejects before anything is served", async () => {
  FakeSocket.made = [];
  const opening = openPreviewTunnel({
    baseUrl: "http://127.0.0.1:8000",
    credential: "c",
    protocolVersion: "2",
    attemptId: "a",
    lease,
    port: 5173,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  const wire = FakeSocket.made[0]!;
  wire.open();
  wire.close(1008, "");
  let error = "";
  try {
    await opening;
  } catch (caught) {
    error = (caught as Error).message;
  }
  assertEquals(error, "PREVIEW_TUNNEL_REFUSED");
});

test("a request reaches only the registered port, without the proxy's own headers", async () => {
  const asked: { url: string; headers: Headers; method: string }[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    asked.push({
      url,
      headers: new Headers(init.headers),
      method: init.method ?? "GET",
    });
    return Promise.resolve(
      new Response("hello", {
        status: 201,
        headers: { "content-type": "text/plain", "content-encoding": "gzip" },
      }),
    );
  }) as unknown as typeof fetch;
  const { wire } = await connected(fetcher);
  wire.deliver(JSON.stringify({
    t: "http",
    id: 7,
    method: "GET",
    path: "//169.254.169.254/latest?x=1",
    headers: [["accept", "text/html"], ["host", "evil.example"], [
      "connection",
      "upgrade",
    ]],
  }));
  wire.deliver(JSON.stringify({ t: "end", id: 7 }));
  await settle();
  assertEquals(asked.map((item) => item.url), [
    "http://localhost:5173//169.254.169.254/latest?x=1",
  ]);
  assertEquals(asked[0]!.headers.get("accept"), "text/html");
  assertEquals(asked[0]!.headers.get("host"), null);
  assertEquals(asked[0]!.headers.get("connection"), null);
  const sent = controls(wire).filter((item) => item.t !== "hello");
  assertEquals(sent[0], {
    t: "head",
    id: 7,
    status: 201,
    headers: [["content-type", "text/plain"]],
  });
  assertEquals(sent[1], { t: "end", id: 7 });
  const body = wire.sent.find((item) => typeof item !== "string");
  const decoded = decodeTunnelData(body as Uint8Array)!;
  assertEquals(decoded.kind, TUNNEL_BODY);
  assertEquals(decoded.id, 7);
  assertEquals(new TextDecoder().decode(decoded.payload), "hello");
  wire.close();
});

test("headers the worker sets for its own upstream replace the same names from the viewer", async () => {
  const asked: Headers[] = [];
  const fetcher = ((_url: string, init: RequestInit) => {
    asked.push(new Headers(init.headers));
    return Promise.resolve(new Response("ok"));
  }) as unknown as typeof fetch;
  const { wire } = await connected(fetcher, { "x-upstream-token": "secret" });
  wire.deliver(JSON.stringify({
    t: "http",
    id: 3,
    method: "GET",
    path: "/screen.png",
    headers: [["x-upstream-token", "viewer-guess"], ["accept", "image/png"]],
  }));
  wire.deliver(JSON.stringify({ t: "end", id: 3 }));
  await settle();
  assertEquals(asked[0]!.get("x-upstream-token"), "secret");
  assertEquals(asked[0]!.get("accept"), "image/png");
  wire.close();
});

test("a path that could name another host is refused without a request", async () => {
  let asked = 0;
  const fetcher = (() => {
    asked += 1;
    return Promise.resolve(new Response("x"));
  }) as unknown as typeof fetch;
  const { wire } = await connected(fetcher);
  for (
    const [id, path] of [
      [1, "@evil.example/x"],
      [2, "evil.example/x"],
      [3, "/a b"],
      [4, "/\\evil.example"],
    ] as const
  ) {
    wire.deliver(
      JSON.stringify({ t: "http", id, method: "GET", path, headers: [] }),
    );
  }
  await settle();
  assertEquals(asked, 0);
  assertEquals(
    controls(wire).filter((item) => item.t === "error").map((item) => item.id),
    [1, 2, 3, 4],
  );
  wire.close();
});

test("a socket opens on the registered port and relays both ways", async () => {
  const { wire } = await connected(fetch);
  wire.deliver(JSON.stringify({
    t: "socket",
    id: 9,
    path: "/hmr",
    headers: [["cookie", "theme=dark"], ["sec-websocket-key", "k"]],
    protocols: ["vite-hmr"],
  }));
  const upstream = FakeSocket.made[1]!;
  assertEquals(upstream.url, "ws://localhost:5173/hmr");
  const init = upstream.init as { protocols: string[]; headers: Headers };
  assertEquals(init.protocols, ["vite-hmr"]);
  assertEquals(init.headers.get("cookie"), "theme=dark");
  assertEquals(init.headers.get("sec-websocket-key"), null);
  upstream.protocol = "vite-hmr";
  upstream.open();
  assertEquals(controls(wire).at(-1), {
    t: "open",
    id: 9,
    protocol: "vite-hmr",
  });
  upstream.deliver("ping");
  const frame = decodeTunnelData(wire.sent.at(-1) as Uint8Array)!;
  assertEquals([frame.kind, frame.id], [2, 9]);
  wire.deliver(
    JSON.stringify({ t: "close", id: 9, code: 4001, reason: "bye" }),
  );
  assertEquals(upstream.readyState, FakeSocket.CLOSED);
  wire.close();
});

test("a tunnel the server never readies rejects and closes", async () => {
  FakeSocket.made = [];
  const opening = openPreviewTunnel({
    baseUrl: "http://127.0.0.1:8000",
    credential: "c",
    protocolVersion: "2",
    attemptId: "a",
    lease,
    port: 5173,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    readyTimeoutMs: 1,
  });
  const wire = FakeSocket.made[0]!;
  wire.open();
  let error = "";
  try {
    await opening;
  } catch (caught) {
    error = (caught as Error).message;
  }
  assertEquals(error, "PREVIEW_TUNNEL_NOT_READY");
  assertEquals(wire.readyState, FakeSocket.CLOSED);
});

test("a request body reaches the app, and one the app does not read is cut off", async () => {
  const bodies: (ReadableStream<Uint8Array> | null)[] = [];
  const signals: AbortSignal[] = [];
  const fetcher = ((_url: string, init: RequestInit) => {
    bodies.push(init.body as ReadableStream<Uint8Array> | null);
    signals.push(init.signal!);
    return new Promise<Response>(() => {});
  }) as unknown as typeof fetch;
  const { wire } = await connected(fetcher);
  wire.deliver(
    JSON.stringify({
      t: "http",
      id: 3,
      method: "POST",
      path: "/",
      headers: [],
    }),
  );
  await settle();
  const chunk = new Uint8Array(TUNNEL_CHUNK_BYTES);
  const frames = TUNNEL_MAX_MESSAGE_BYTES / TUNNEL_CHUNK_BYTES + 1;
  for (let i = 0; i < frames; i++) {
    wire.deliver(encodeTunnelData(TUNNEL_BODY, 3, chunk));
  }
  assertEquals(bodies.length, 1);
  assertEquals(signals[0]!.aborted, true);
  assertEquals(
    controls(wire).filter((item) => item.t === "error").map((item) => item.id),
    [3],
  );
  wire.close();
});

test("a socket message larger than the limit closes that socket only", async () => {
  const { wire } = await connected(fetch);
  wire.deliver(
    JSON.stringify({
      t: "socket",
      id: 5,
      path: "/",
      headers: [],
      protocols: [],
    }),
  );
  const upstream = FakeSocket.made[1]!;
  upstream.open();
  const chunk = new Uint8Array(TUNNEL_CHUNK_BYTES);
  const frames = TUNNEL_MAX_MESSAGE_BYTES / TUNNEL_CHUNK_BYTES + 1;
  for (let i = 0; i < frames; i++) {
    wire.deliver(
      encodeTunnelData(TUNNEL_SOCKET_BINARY | TUNNEL_MORE, 5, chunk),
    );
  }
  assertEquals(upstream.readyState, FakeSocket.CLOSED);
  assertEquals(controls(wire).at(-1), {
    t: "close",
    id: 5,
    code: 1009,
    reason: "",
  });
  assertEquals(wire.readyState, FakeSocket.OPEN);
  wire.close();
});
