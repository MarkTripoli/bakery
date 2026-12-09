import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  type PreviewTunnelRouteOptions,
  type TunnelHello,
  workerPreviewTunnelRoute,
} from "../../apps/server/src/modules/execution/preview-tunnel.ts";
import { PreviewTunnels } from "../../apps/server/src/modules/knowledge/previews/tunnel.ts";

const ATTEMPT = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b";

class FakeSocket {
  readyState = 1;
  binaryType = "blob";
  bufferedAmount = 0;
  sent: unknown[] = [];
  closedWith: { code: number; reason: string } | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: unknown) {
    this.sent.push(data);
  }
  close(code: number, reason: string) {
    if (this.closedWith !== null) return;
    this.closedWith = { code, reason };
    this.readyState = 3;
    this.onclose?.();
  }
}

const hello: TunnelHello = {
  t: "hello",
  authorization: "Bearer worker-credential",
  leaseToken: "lease",
  fence: "1",
  workerSessionId: "session",
  workerSessionGeneration: "1",
};

function open(
  holds: (attemptId: string) => Promise<boolean>,
  extra: Partial<PreviewTunnelRouteOptions> = {},
) {
  const socket = new FakeSocket();
  const tunnels = new PreviewTunnels();
  const request = new Request(
    `http://server/v1/worker/attempts/${ATTEMPT}/previews/tunnel`,
    { headers: { upgrade: "websocket" } },
  );
  const context = {
    req: {
      raw: request,
      param: (name: string) => name === "id" ? ATTEMPT : undefined,
    },
  };
  workerPreviewTunnelRoute(context as never, {
    tunnels,
    holdsAttempt: holds,
    upgradeWebSocket: () => ({
      socket: socket as unknown as WebSocket,
      response: new Response(null),
    }),
    leaseRecheckMs: 5,
    helloTimeoutMs: 20,
    ...extra,
  } as PreviewTunnelRouteOptions);
  return { socket, tunnels };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the lease holder's hello opens the tunnel for its own attempt", async () => {
  const asked: string[] = [];
  const { socket, tunnels } = open((id) => {
    asked.push(id);
    return Promise.resolve(true);
  });
  socket.onmessage?.({ data: JSON.stringify(hello) });
  await wait(1);
  assertEquals(asked[0], ATTEMPT);
  assertEquals(socket.sent, [JSON.stringify({ t: "ready" })]);
  assertEquals(tunnels.get(ATTEMPT) !== undefined, true);
  socket.close(1000, "");
  assertEquals(tunnels.get(ATTEMPT), undefined);
});

test("a hello that does not prove the lease is refused and no tunnel opens", async () => {
  const { socket, tunnels } = open(() => Promise.resolve(false));
  socket.onmessage?.({ data: JSON.stringify(hello) });
  await wait(1);
  assertEquals(socket.closedWith?.code, 1008);
  assertEquals(tunnels.get(ATTEMPT), undefined);
});

test("a malformed hello is refused without asking the database", async () => {
  let asked = false;
  const { socket } = open(() => {
    asked = true;
    return Promise.resolve(true);
  });
  socket.onmessage?.({ data: JSON.stringify({ ...hello, extra: 1 }) });
  await wait(1);
  assertEquals(asked, false);
  assertEquals(socket.closedWith?.code, 1008);
});

test("a second frame while the hello is checked is refused", async () => {
  let release: (value: boolean) => void = () => undefined;
  const { socket, tunnels } = open(() =>
    new Promise((resolve) => {
      release = resolve;
    })
  );
  socket.onmessage?.({ data: JSON.stringify(hello) });
  socket.onmessage?.({ data: JSON.stringify(hello) });
  assertEquals(socket.closedWith?.code, 1008);
  release(true);
  await wait(1);
  assertEquals(tunnels.get(ATTEMPT), undefined);
});

test("a socket that never says hello is closed", async () => {
  const { socket } = open(() => Promise.resolve(true));
  await wait(40);
  assertEquals(socket.closedWith?.code, 1008);
});

test("the tunnel closes once the lease no longer holds", async () => {
  let holds = true;
  const { socket, tunnels } = open(() => Promise.resolve(holds));
  socket.onmessage?.({ data: JSON.stringify(hello) });
  await wait(1);
  assertEquals(tunnels.get(ATTEMPT) !== undefined, true);
  holds = false;
  await wait(30);
  assertEquals(socket.closedWith?.reason, "lease ended");
  assertEquals(tunnels.get(ATTEMPT), undefined);
});
