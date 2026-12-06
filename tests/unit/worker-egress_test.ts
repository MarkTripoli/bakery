import { assertEquals, assertThrows } from "@std/assert";
import { connect, createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  EgressEntryInvalidError,
  endpointKey,
  formatRouteMap,
  parseEgressEndpoint,
  parseEgressList,
  parseRouteMap,
  planEgress,
  serveOuterRelay,
} from "../../apps/worker/src/egress.ts";
import { readWorkerLaunchPermissions } from "../../apps/worker/src/config.ts";

Deno.test("an egress entry is a lower-cased host or address with a port, and nothing else", () => {
  assertEquals(parseEgressEndpoint("API.Anthropic.com:443"), {
    host: "api.anthropic.com",
    port: 443,
  });
  assertEquals(parseEgressEndpoint("[2001:db8::1]:8443"), {
    host: "2001:db8::1",
    port: 8443,
  });
  for (
    const bad of [
      "api.anthropic.com",
      ":443",
      "host:0",
      "host:65536",
      "host:44x",
      "a b:443",
      "-bad.example:443",
      "2001:db8::1:443",
      "*.example.com:443",
    ]
  ) {
    assertThrows(() => parseEgressEndpoint(bad), EgressEntryInvalidError, bad);
  }
});

Deno.test("an egress list drops blanks and repeats and keeps the order", () => {
  assertEquals(
    parseEgressList(" b.example:443, ,a.example:443,b.example:443").map(
      endpointKey,
    ),
    ["b.example:443", "a.example:443"],
  );
  assertEquals(parseEgressList(undefined), []);
});

Deno.test("a plan keeps loopback in place, gives each name one address and adds literals to loopback", () => {
  const plan = planEgress(parseEgressList(
    "127.0.0.1:8000,localhost:9000,api.example.com:443,api.example.com:8443,other.example.com:443,10.1.2.3:443,[2001:db8::1]:443",
  ));
  assertEquals(
    plan.routes.map((route) => [
      route.host,
      route.port,
      route.address,
      route.addToLoopback,
    ]),
    [
      ["127.0.0.1", 8000, "127.0.0.1", false],
      ["localhost", 9000, "127.0.0.1", false],
      ["api.example.com", 443, "127.77.0.1", false],
      ["api.example.com", 8443, "127.77.0.1", false],
      ["other.example.com", 443, "127.77.0.2", false],
      ["10.1.2.3", 443, "10.1.2.3", true],
      ["2001:db8::1", 443, "2001:db8::1", true],
    ],
  );
  assertEquals(
    plan.hostsFile,
    "127.0.0.1 localhost\n::1 localhost\n127.77.0.1 api.example.com\n127.77.0.2 other.example.com\n",
  );
  assertEquals(parseRouteMap(formatRouteMap(plan)), plan.routes);
});

async function listener(): Promise<{
  port: number;
  hits: () => number;
  close: () => void;
}> {
  let hits = 0;
  const server = createServer((socket) => {
    hits += 1;
    socket.end("served");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("bound");
  return { port: address.port, hits: () => hits, close: () => server.close() };
}

async function ask(socketPath: string, request: string): Promise<string> {
  return await new Promise((resolve) => {
    const socket = connect(socketPath);
    let received = "";
    socket.on("connect", () => socket.write(request));
    socket.on("data", (chunk) => received += chunk);
    socket.on("error", () => resolve(received));
    socket.on("close", () => resolve(received));
    setTimeout(() => {
      socket.destroy();
      resolve(received);
    }, 1500);
  });
}

Deno.test("the outside relay dials only an exactly listed endpoint", async () => {
  const listed = await listener();
  const unlisted = await listener();
  const directory = mkdtempSync(join("/var/tmp", "bakery-egress-test-"));
  const socketPath = join(directory, "relay.sock");
  const relay = serveOuterRelay(socketPath, [
    { host: "127.0.0.1", port: listed.port },
  ]);
  await new Promise<void>((resolve) => relay.on("listening", () => resolve()));
  try {
    assertEquals(
      await ask(socketPath, `127.0.0.1:${listed.port}\n`),
      "served",
    );
    assertEquals(await ask(socketPath, `127.0.0.1:${unlisted.port}\n`), "");
    assertEquals(await ask(socketPath, `localhost:${listed.port}\n`), "");
    assertEquals(await ask(socketPath, "x".repeat(400)), "");
    assertEquals([listed.hits(), unlisted.hits()], [1, 0]);
  } finally {
    relay.close();
    listed.close();
    unlisted.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

Deno.test("harness hosts and the operator list join the worker grants, and the tool gateway listener stays out of egress", () => {
  const base = {
    BAKERY_ENV: "test",
    BAKERY_SERVER_URL: "http://127.0.0.1:8000",
    BAKERY_WORKER_CAPABILITIES: "git",
    HOME: "/tmp",
  };
  assertEquals(readWorkerLaunchPermissions(base, "/workspace").egress, [
    "127.0.0.1:8000",
  ]);
  const claude = readWorkerLaunchPermissions({
    ...base,
    BAKERY_CLAUDE_HARNESS: "1",
    BAKERY_CLAUDE_HARNESS_REPOSITORY: "/tmp/repo",
    BAKERY_WORKER_EGRESS_ALLOW: "mirror.example.com:443",
  }, "/workspace");
  assertEquals(claude.egress, [
    "127.0.0.1:8000",
    "api.anthropic.com:443",
    "console.anthropic.com:443",
    "platform.claude.com:443",
    "mirror.example.com:443",
  ]);
  assertEquals(claude.net.includes("127.0.0.1:0"), true);
  assertEquals(claude.egress.includes("127.0.0.1:0"), false);
});
