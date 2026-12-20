import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { shortTempRoot } from "../helpers/short-temp-root.ts";
import { join } from "node:path";
import { connect, createServer, type Server, Socket } from "node:net";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  connectWithin,
  dialPublicHost,
  dialThroughGateway,
  EGRESS_GATEWAY_ADDRESS,
  EGRESS_GATEWAY_KEY,
  EGRESS_GATEWAY_PORT,
  GATEWAY_IDLE_MS,
  isPublicAddress,
  newGatewayNonce,
  newGatewayToken,
  parseGatewayRequest,
  registerWithGateway,
} from "../../apps/worker/src/egress-gateway.ts";
import {
  closeOuterRelay,
  parseEgressList,
  serveOuterRelay,
} from "../../apps/worker/src/egress.ts";
import { CHECK_RELAY_IDLE_MS } from "../../apps/worker/src/check-network.ts";

const TOKEN = newGatewayToken();
const OTHER_TOKEN = newGatewayToken();
const NONCE = newGatewayNonce();
const OTHER_NONCE = newGatewayNonce();

test("the gateway lives at one reserved loopback endpoint", () => {
  assertEquals(
    EGRESS_GATEWAY_KEY,
    `${EGRESS_GATEWAY_ADDRESS}:${EGRESS_GATEWAY_PORT}`,
  );
  assertEquals(EGRESS_GATEWAY_ADDRESS.startsWith("127.77."), true);
});

test("a gateway token is 43 url-safe characters and never repeats", () => {
  assertEquals(/^[A-Za-z0-9_-]{43}$/.test(TOKEN), true);
  assert(TOKEN !== OTHER_TOKEN);
});

test("a gateway request is a register, or a connect to a plain host on 443", () => {
  assertEquals(parseGatewayRequest(`register ${NONCE} ${TOKEN}`), {
    kind: "register",
    nonce: NONCE,
    token: TOKEN,
  });
  assertEquals(parseGatewayRequest(`connect ${TOKEN} registry.npmjs.org:443`), {
    kind: "connect",
    token: TOKEN,
    host: "registry.npmjs.org",
    port: 443,
  });
  for (
    const bad of [
      "",
      "register",
      "register short",
      `register ${TOKEN}`,
      `register ${NONCE} short`,
      `register ${NONCE} ${TOKEN} extra`,
      `connect ${TOKEN}`,
      `connect ${TOKEN} registry.npmjs.org`,
      `connect ${TOKEN} registry.npmjs.org:80`,
      `connect ${TOKEN} registry.npmjs.org:4430`,
      `connect ${TOKEN} 10.0.0.1:443`,
      `connect ${TOKEN} localhost:443`,
      `connect ${TOKEN} *.npmjs.org:443`,
      `connect ${TOKEN} Registry.npmjs.org:443`,
      `connect ${TOKEN} [::1]:443`,
      `connect ${TOKEN} a.example:443 extra`,
      `dial ${TOKEN} a.example:443`,
    ]
  ) assertEquals(parseGatewayRequest(bad), undefined, bad);
});

test("only a public address may be dialed", () => {
  for (
    const address of [
      "93.184.216.34",
      "1.1.1.1",
      "8.8.8.8",
      "2606:2800:220:1::1",
    ]
  ) assertEquals(isPublicAddress(address), true, address);
  for (
    const address of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "127.77.255.254",
      "169.254.169.254",
      "172.16.0.9",
      "172.31.255.255",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "ff02::1",
      "not-an-address",
      "",
    ]
  ) assertEquals(isPublicAddress(address), false, address);
});

test("a name that resolves to a loopback address is refused before any connection", async () => {
  let refusal: unknown;
  try {
    await dialPublicHost(
      "localhost",
      443,
      () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
    );
  } catch (error) {
    refusal = error;
  }
  assertEquals(
    (refusal as Error | undefined)?.message,
    "GATEWAY_TARGET_NOT_PUBLIC",
  );
});

test("a name with even one non-public address is refused", async () => {
  let refusal: unknown;
  try {
    await dialPublicHost(
      "mixed.example.com",
      443,
      () =>
        Promise.resolve([
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.5", family: 4 },
        ]),
    );
  } catch (error) {
    refusal = error;
  }
  assertEquals(
    (refusal as Error | undefined)?.message,
    "GATEWAY_TARGET_NOT_PUBLIC",
  );
});

type Harness = {
  socketPath: string;
  dialed: string[];
  echo: Server;
  close: () => void;
};

async function harness(idleMs = 5_000): Promise<Harness> {
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const socketPath = join(directory, "s");
  const dialed: string[] = [];
  const echo = createServer((socket) => {
    socket.on("data", (chunk) => socket.write(`echo:${chunk}`));
    socket.on("error", () => socket.destroy());
  });
  const echoPath = join(directory, "e");
  await new Promise<void>((resolve) => echo.listen(echoPath, () => resolve()));
  const relay = serveOuterRelay(
    socketPath,
    parseEgressList(EGRESS_GATEWAY_KEY),
    {
      gatewayNonce: NONCE,
      gatewayIdleMs: idleMs,
      gatewayMaxOpen: 2,
      gatewayDial: (host, port) => {
        dialed.push(`${host}:${port}`);
        return Promise.resolve(
          connect(echoPath),
        );
      },
    },
  );
  await new Promise<void>((resolve) =>
    relay.once("listening", () => resolve())
  );
  return {
    socketPath,
    dialed,
    echo,
    close: () => {
      relay.close();
      echo.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function ask(
  socketPath: string,
  lines: readonly string[],
  settleMs = 300,
): Promise<string> {
  return new Promise((resolve) => {
    const socket: Socket = connect(socketPath);
    let reply = "";
    socket.on("connect", () => socket.write(lines.join("")));
    socket.on("data", (chunk) => reply += chunk);
    socket.on("close", () => resolve(reply));
    socket.on("error", () => socket.destroy());
    setTimeout(() => {
      socket.destroy();
      resolve(reply);
    }, settleMs);
  });
}

const prefix = `${EGRESS_GATEWAY_KEY}\n`;

test("only the holder of the relay nonce can register, and a later registration replaces the token", async () => {
  const gateway = await harness();
  try {
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `register ${OTHER_NONCE} ${TOKEN}\n`,
      ]),
      "",
    );
    assertEquals(
      await ask(gateway.socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]),
      "ok\n",
    );
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `register ${NONCE} ${OTHER_TOKEN}\n`,
      ]),
      "ok\n",
    );
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `connect ${TOKEN} a.example:443\n`,
        "hi",
      ]),
      "",
    );
    assertEquals(gateway.dialed, []);
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `connect ${OTHER_TOKEN} a.example:443\n`,
        "hi",
      ]),
      "ok\necho:hi",
    );
    assertEquals(gateway.dialed, ["a.example:443"]);
  } finally {
    gateway.close();
  }
});

test("a relay started without a nonce accepts no registration", async () => {
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const socketPath = join(directory, "s");
  const relay = serveOuterRelay(
    socketPath,
    parseEgressList(EGRESS_GATEWAY_KEY),
  );
  await new Promise<void>((resolve) =>
    relay.once("listening", () => resolve())
  );
  try {
    assertEquals(
      await ask(socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]),
      "",
    );
  } finally {
    relay.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a connect before any registration or with another token dials nothing", async () => {
  const gateway = await harness();
  try {
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `connect ${TOKEN} a.example:443\n`,
        "hi",
      ]),
      "",
    );
    await ask(gateway.socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]);
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `connect ${OTHER_TOKEN} a.example:443\n`,
        "hi",
      ]),
      "",
    );
    assertEquals(gateway.dialed, []);
  } finally {
    gateway.close();
  }
});

test("a registered token dials the named host and carries the bytes both ways", async () => {
  const gateway = await harness();
  try {
    await ask(gateway.socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]);
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `connect ${TOKEN} Reach.example.test:443\n`,
        "hello",
      ]),
      "",
    );
    assertEquals(gateway.dialed, []);
    assertEquals(
      await ask(gateway.socketPath, [
        prefix,
        `connect ${TOKEN} reach.example.test:443\n`,
        "hello",
      ]),
      "ok\necho:hello",
    );
    assertEquals(gateway.dialed, ["reach.example.test:443"]);
  } finally {
    gateway.close();
  }
});

test("a registered token still cannot ask for another port, an address or a wildcard", async () => {
  const gateway = await harness();
  try {
    await ask(gateway.socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]);
    for (
      const target of [
        "reach.example.test:80",
        "127.0.0.1:443",
        "10.0.0.1:443",
        "*.example.test:443",
        "localhost:443",
      ]
    ) {
      assertEquals(
        await ask(gateway.socketPath, [
          prefix,
          `connect ${TOKEN} ${target}\n`,
          "hello",
        ]),
        "",
        target,
      );
    }
    assertEquals(gateway.dialed, []);
  } finally {
    gateway.close();
  }
});

test("a relay that was not given the gateway endpoint closes a gateway request", async () => {
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const socketPath = join(directory, "s");
  const relay = serveOuterRelay(socketPath, parseEgressList("a.example:443"));
  await new Promise<void>((resolve) =>
    relay.once("listening", () => resolve())
  );
  try {
    assertEquals(
      await ask(socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]),
      "",
    );
  } finally {
    relay.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("an endless first line is cut off", async () => {
  const gateway = await harness();
  try {
    assertEquals(
      await ask(gateway.socketPath, [prefix, "x".repeat(5_000)]),
      "",
    );
  } finally {
    gateway.close();
  }
});

function openRaw(socketPath: string, lines: string): Socket {
  const socket: Socket = connect(socketPath);
  socket.on("connect", () => socket.write(lines));
  socket.on("error", () => socket.destroy());
  return socket;
}

function collect(
  socket: Socket,
): { text: () => string; closed: () => boolean } {
  let text = "";
  let closed = false;
  socket.on("data", (chunk) => text += chunk);
  socket.on("close", () => closed = true);
  return { text: () => text, closed: () => closed };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("a token cannot hold more connections than the cap and frees a slot when one closes", async () => {
  const gateway = await harness();
  const sockets: Socket[] = [];
  try {
    await ask(gateway.socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]);
    const request = `${prefix}connect ${TOKEN} a.example:443\n`;
    const views = [0, 1, 2].map(() => {
      const socket = openRaw(gateway.socketPath, request);
      sockets.push(socket);
      return collect(socket);
    });
    await pause(120);
    assertEquals(views.map((view) => view.text()), [
      "ok\n",
      "ok\n",
      "busy\n",
    ]);
    assertEquals(views[2]!.closed(), true);
    sockets[0]!.destroy();
    await pause(60);
    const again = openRaw(gateway.socketPath, request);
    sockets.push(again);
    const view = collect(again);
    await pause(120);
    assertEquals(view.text(), "ok\n");
  } finally {
    for (const socket of sockets) socket.destroy();
    gateway.close();
  }
});

test("an idle connection through the gateway is closed", async () => {
  const gateway = await harness(120);
  let socket: Socket | undefined;
  try {
    await ask(gateway.socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]);
    socket = openRaw(
      gateway.socketPath,
      `${prefix}connect ${TOKEN} a.example:443\n`,
    );
    const view = collect(socket);
    await pause(60);
    assertEquals(view.closed(), false);
    await pause(400);
    assertEquals(view.closed(), true);
  } finally {
    socket?.destroy();
    gateway.close();
  }
});

async function lineServer(
  reply: (socket: Socket) => void,
): Promise<{ path: string; close: () => void }> {
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const path = join(directory, "g");
  const server = createServer((socket) => {
    socket.on("data", () => reply(socket));
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  return {
    path,
    close: () => {
      server.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

async function dialFailure(
  reply: (socket: Socket) => void,
  timeoutMs = 80,
): Promise<string | undefined> {
  const server = await lineServer(reply);
  try {
    await dialThroughGateway(
      TOKEN,
      "a.example",
      443,
      timeoutMs,
      () => connect(server.path),
    );
    return undefined;
  } catch (error) {
    return (error as Error).message;
  } finally {
    server.close();
  }
}

test("the gateway client does not hand back a socket before the gateway said ok", async () => {
  assertEquals(await dialFailure(() => {}), "GATEWAY_REPLY_TIMEOUT");
  assertEquals(
    await dialFailure((socket) => socket.destroy()),
    "GATEWAY_CLOSED",
  );
  assertEquals(
    await dialFailure((socket) => socket.write("no\n")),
    "GATEWAY_REFUSED",
  );
  assertEquals(
    await dialFailure((socket) => socket.write("busy\n")),
    "GATEWAY_BUSY",
  );
  assertEquals(
    await dialFailure((socket) => socket.write("x".repeat(64))),
    "GATEWAY_REFUSED",
  );
  const server = await lineServer((socket) => socket.write("ok\nfirst"));
  try {
    const socket = await dialThroughGateway(
      TOKEN,
      "a.example",
      443,
      500,
      () => connect(server.path),
    );
    const view = collect(socket);
    socket.resume();
    await pause(60);
    assertEquals(view.text(), "first");
    socket.destroy();
  } finally {
    server.close();
  }
});

test("a dial that never resolves or never connects gives up", async () => {
  let refusal: unknown;
  try {
    await dialPublicHost(
      "slow.example.com",
      443,
      () => new Promise(() => {}),
      30,
    );
  } catch (error) {
    refusal = error;
  }
  assertEquals(
    (refusal as Error | undefined)?.message,
    "GATEWAY_RESOLVE_TIMEOUT",
  );
  let silent: Socket | undefined;
  refusal = undefined;
  try {
    await connectWithin("a.example.com", 443, 30, () => {
      silent = new Socket();
      return silent;
    });
  } catch (error) {
    refusal = error;
  }
  assertEquals(
    (refusal as Error | undefined)?.message,
    "GATEWAY_CONNECT_TIMEOUT",
  );
  assertEquals(silent?.destroyed, true);
});

test("addresses that are never a public destination are refused, mapped forms included", () => {
  for (
    const address of [
      "::8.8.8.8",
      "::ffff:8.8.8.8",
      "::ffff:808:808",
      "::ffff:10.0.0.1",
      "192.88.99.1",
      "0.0.0.0",
      "::",
    ]
  ) assertEquals(isPublicAddress(address), false, address);
  for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"]) {
    assertEquals(isPublicAddress(address), true, address);
  }
});

test("a worker without the relay nonce cannot register", async () => {
  assertEquals(await registerWithGateway(TOKEN, undefined), false);
});

async function farEnd(
  serve: (socket: Socket) => void,
  allowHalfOpen = false,
): Promise<{ path: string; directory: string; server: Server }> {
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const path = join(directory, "f");
  const server = createServer({ allowHalfOpen }, (socket) => {
    socket.on("error", () => socket.destroy());
    serve(socket);
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  return { path, directory, server };
}

async function plainRelay(
  dial: () => Socket | Promise<Socket>,
  halfCloseMs?: number,
): Promise<{ socketPath: string; relay: Server; directory: string }> {
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const socketPath = join(directory, "s");
  const relay = serveOuterRelay(socketPath, parseEgressList("a.example:443"), {
    dial,
    halfCloseMs,
  });
  await new Promise<void>((resolve) =>
    relay.once("listening", () => resolve())
  );
  return { socketPath, relay, directory };
}

test("a tunnel whose far side ends closes and frees its gateway slot", async () => {
  const far = await farEnd((socket) =>
    socket.once("data", () => socket.end("bye"))
  );
  const directory = mkdtempSync(join(shortTempRoot(), "bakery-gateway-"));
  const socketPath = join(directory, "s");
  const relay = serveOuterRelay(
    socketPath,
    parseEgressList(EGRESS_GATEWAY_KEY),
    {
      gatewayNonce: NONCE,
      gatewayMaxOpen: 2,
      gatewayDial: () => Promise.resolve(connect(far.path)),
    },
  );
  await new Promise<void>((resolve) =>
    relay.once("listening", () => resolve())
  );
  try {
    await ask(socketPath, [prefix, `register ${NONCE} ${TOKEN}\n`]);
    const request = [prefix, `connect ${TOKEN} a.example:443\n`, "hi"];
    for (let round = 0; round < 4; round += 1) {
      assertEquals(await ask(socketPath, request), "ok\nbye", `${round}`);
    }
  } finally {
    relay.close();
    far.server.close();
    rmSync(directory, { recursive: true, force: true });
    rmSync(far.directory, { recursive: true, force: true });
  }
});

test("a tunnel left half closed is torn down after a short grace", async () => {
  let farClosed = false;
  const far = await farEnd((socket) => {
    socket.on("close", () => farClosed = true);
    socket.end("bye");
  });
  const relay = await plainRelay(
    () => connect({ path: far.path, allowHalfOpen: true }),
    80,
  );
  const client = new Socket({ allowHalfOpen: true });
  try {
    const view = collect(client);
    client.on("error", () => client.destroy());
    client.connect(relay.socketPath, () => client.write("a.example:443\n"));
    let ended = false;
    client.on("end", () => ended = true);
    await pause(40);
    assertEquals(view.text(), "bye");
    assertEquals(farClosed, false);
    await pause(300);
    assertEquals(farClosed, true);
    assertEquals(ended, true);
  } finally {
    client.destroy();
    relay.relay.close();
    far.server.close();
    rmSync(relay.directory, { recursive: true, force: true });
    rmSync(far.directory, { recursive: true, force: true });
  }
});

test("an upstream that connects after its client left is closed at once", async () => {
  const far = await farEnd(() => {}, true);
  let upstream: Socket | undefined;
  const relay = await plainRelay(
    () =>
      new Promise<Socket>((resolve) =>
        setTimeout(() => {
          upstream = connect(far.path);
          resolve(upstream);
        }, 80)
      ),
  );
  try {
    const client = openRaw(relay.socketPath, "a.example:443\n");
    await pause(30);
    client.destroy();
    await pause(150);
    assertEquals(upstream?.destroyed, true);
  } finally {
    relay.relay.close();
    far.server.close();
    rmSync(relay.directory, { recursive: true, force: true });
    rmSync(far.directory, { recursive: true, force: true });
  }
});

test("closing a relay closes the tunnels it still holds", async () => {
  const far = await farEnd(() => {});
  let upstream: Socket | undefined;
  const relay = await plainRelay(() => {
    upstream = connect(far.path);
    return upstream;
  });
  try {
    const client = openRaw(relay.socketPath, "a.example:443\n");
    const view = collect(client);
    await pause(60);
    assertEquals(view.closed(), false);
    closeOuterRelay(relay.relay);
    await pause(60);
    assertEquals(view.closed(), true);
    assertEquals(upstream?.destroyed, true);
  } finally {
    far.server.close();
    rmSync(relay.directory, { recursive: true, force: true });
    rmSync(far.directory, { recursive: true, force: true });
  }
});

test("a quiet tunnel is cut within a minute", () => {
  assertEquals(GATEWAY_IDLE_MS <= 60_000, true);
  assertEquals(CHECK_RELAY_IDLE_MS <= 60_000, true);
});
