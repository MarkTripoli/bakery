import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, createServer, type Server, type Socket } from "node:net";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  dialPublicHost,
  EGRESS_GATEWAY_ADDRESS,
  EGRESS_GATEWAY_KEY,
  EGRESS_GATEWAY_PORT,
  isPublicAddress,
  newGatewayToken,
  parseGatewayRequest,
} from "../../apps/worker/src/egress-gateway.ts";
import {
  parseEgressList,
  serveOuterRelay,
} from "../../apps/worker/src/egress.ts";

const TOKEN = newGatewayToken();
const OTHER_TOKEN = newGatewayToken();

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
  assertEquals(parseGatewayRequest(`register ${TOKEN}`), {
    kind: "register",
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
      `register ${TOKEN} extra`,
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

async function harness(): Promise<Harness> {
  const directory = mkdtempSync(join(tmpdir(), "bakery-gateway-"));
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

test("the first registration is kept and no later one replaces it", async () => {
  const gateway = await harness();
  try {
    assertEquals(
      await ask(gateway.socketPath, [prefix, `register ${TOKEN}\n`]),
      "ok\n",
    );
    assertEquals(
      await ask(gateway.socketPath, [prefix, `register ${OTHER_TOKEN}\n`]),
      "",
    );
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
    await ask(gateway.socketPath, [prefix, `register ${TOKEN}\n`]);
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
    await ask(gateway.socketPath, [prefix, `register ${TOKEN}\n`]);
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
      "echo:hello",
    );
    assertEquals(gateway.dialed, ["reach.example.test:443"]);
  } finally {
    gateway.close();
  }
});

test("a registered token still cannot ask for another port, an address or a wildcard", async () => {
  const gateway = await harness();
  try {
    await ask(gateway.socketPath, [prefix, `register ${TOKEN}\n`]);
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
  const directory = mkdtempSync(join(tmpdir(), "bakery-gateway-"));
  const socketPath = join(directory, "s");
  const relay = serveOuterRelay(socketPath, parseEgressList("a.example:443"));
  await new Promise<void>((resolve) =>
    relay.once("listening", () => resolve())
  );
  try {
    assertEquals(await ask(socketPath, [prefix, `register ${TOKEN}\n`]), "");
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
