import { test } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertEquals } from "../helpers/assert.ts";

const NODE = process.versions.deno === undefined
  ? process.execPath
  : execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" })
    .trim();

const bootstrap = fileURLToPath(
  new URL("../../apps/worker/src/net-guard-bootstrap.ts", import.meta.url),
);
const guard = new URL("../../apps/worker/src/net-guard.ts", import.meta.url)
  .href;

const PROBE = `
import net from "node:net";
const { issueLoopbackGrants } = await import(process.env.GUARD_MODULE);
const grants = issueLoopbackGrants();
const outcome = async (run) => {
  try {
    await run();
    return "allowed";
  } catch (error) {
    return error.code === "ERR_NET_NOT_ALLOWED" ? "refused" : "failed:" + error.code;
  }
};
const reach = (host, port) => new Promise((resolve, reject) => {
  const socket = net.connect(port, host);
  socket.once("connect", () => { socket.destroy(); resolve(); });
  socket.once("error", reject);
});
const listen = (host, port) => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(port, host, () => { server.close(); resolve(); });
});
const [port, otherPort] = process.argv.slice(2).map(Number);
const before = await outcome(() => reach("127.0.0.1", port));
const release = grants.permitConnect(port);
const granted = {
  ipv4: await outcome(() => reach("127.0.0.1", port)),
  name: await outcome(() => reach("localhost", port)),
  otherPort: await outcome(() => reach("127.0.0.1", otherPort)),
  remote: await outcome(() => reach("192.0.2.1", port)),
};
const second = grants.permitConnect(port);
release();
const heldBySecond = await outcome(() => reach("127.0.0.1", port));
second();
second();
const after = await outcome(() => reach("127.0.0.1", port));
const listenBefore = await outcome(() => listen("127.0.0.1", 0));
const releaseListen = grants.permitListen();
const secondListen = grants.permitListen();
const listenGranted = {
  ephemeral: await outcome(() => listen("127.0.0.1", 0)),
  fixedPort: await outcome(() => listen("127.0.0.1", port)),
  wildcard: await outcome(() => listen("0.0.0.0", 0)),
};
releaseListen();
const heldBySecondListen = await outcome(() => listen("127.0.0.1", 0));
secondListen();
secondListen();
const listenAfter = await outcome(() => listen("127.0.0.1", 0));
let reissued = "issued";
try { issueLoopbackGrants(); } catch (error) { reissued = error.message; }
let invalid = "accepted";
try { grants.permitConnect(0); } catch (error) { invalid = error.message; }
console.log(JSON.stringify({ before, granted, heldBySecond, after, listenBefore, listenGranted, heldBySecondListen, listenAfter, reissued, invalid }));
`;

const DRIVER = `
import { spawn } from "node:child_process";
import { createServer } from "node:net";
const listening = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const open = createServer((socket) => socket.end());
const other = createServer((socket) => socket.end());
await listening(open);
await listening(other);
const ports = [open.address().port, other.address().port];
const child = spawn(process.execPath, ["--import", process.env.GUARD_BOOTSTRAP, "--input-type=module", "-e", process.env.GUARD_PROBE, "--", ...ports.map(String)], {
  env: { GUARD_MODULE: process.env.GUARD_MODULE, BAKERY_WORKER_NET_ALLOW: "", BAKERY_WORKER_RUN_ALLOW: process.execPath },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
let err = "";
child.stdout.on("data", (chunk) => out += chunk);
child.stderr.on("data", (chunk) => err += chunk);
const status = await new Promise((resolve) => child.once("close", resolve));
open.close();
other.close();
console.log(JSON.stringify({ status, out, err }));
`;

test("a loopback grant opens one port for the holder and closes when released, and listening stays refused beyond port 0", async () => {
  const child = spawn(NODE, ["--input-type=module", "-e", DRIVER], {
    env: {
      GUARD_BOOTSTRAP: bootstrap,
      GUARD_PROBE: PROBE,
      GUARD_MODULE: guard,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.on("data", (chunk) => err += chunk);
  assertEquals(
    await new Promise((resolve) => child.once("close", resolve)),
    0,
    err,
  );
  const probed = JSON.parse(out.trim().split("\n").at(-1)!);
  assertEquals(probed.status, 0, probed.err);
  assertEquals(JSON.parse(probed.out.trim().split("\n").at(-1)!), {
    before: "refused",
    granted: {
      ipv4: "allowed",
      name: "allowed",
      otherPort: "refused",
      remote: "refused",
    },
    heldBySecond: "allowed",
    after: "refused",
    listenBefore: "refused",
    listenGranted: {
      ephemeral: "allowed",
      fixedPort: "refused",
      wildcard: "refused",
    },
    heldBySecondListen: "allowed",
    listenAfter: "refused",
    reissued: "LOOPBACK_GRANTS_ALREADY_ISSUED",
    invalid: "LOOPBACK_GRANT_PORT_INVALID",
  });
});

const SERVER_PROBE = `
import net from "node:net";
const { issueLoopbackGrants } = await import(process.env.GUARD_MODULE);
const { serveOnLoopback } = await import(process.env.SIMULATOR_MODULE);
const grants = issueLoopbackGrants();
const outcome = async (run) => {
  try {
    return await run();
  } catch (error) {
    return error.code === "ERR_NET_NOT_ALLOWED" ? "refused" : "failed:" + error.code;
  }
};
const GET_SCREEN = "GET /screen.png HTTP/1.0\\r\\n\\r\\n";
const fetchHead = (port, request = GET_SCREEN) => new Promise((resolve, reject) => {
  const socket = net.connect(port, "127.0.0.1");
  let received = "";
  socket.on("data", (chunk) => received += chunk);
  socket.once("error", reject);
  socket.once("close", () => resolve(received.split("\\r\\n")[0]));
  socket.write(request);
});
const seen = [];
const handler = async (request) => {
  seen.push({ method: request.method, token: request.headers.get("x-bakery-screen-token"), body: await request.text() });
  return new Response("x", { status: 200 });
};
const input = (body, extra = "") => "POST /input HTTP/1.0\\r\\n" + extra + "content-length: " + body.length + "\\r\\n\\r\\n" + body;
const unguarded = await outcome(() => serveOnLoopback(handler));
const releaseListen = grants.permitListen();
const served = await serveOnLoopback(handler);
releaseListen();
const beforeConnectGrant = await outcome(() => fetchHead(served.port));
const releaseConnect = grants.permitConnect(served.port);
const granted = await outcome(() => fetchHead(served.port));
const posted = await outcome(() => fetchHead(served.port, input('{"kind":"key","key":"back"}', "x-bakery-screen-token: abc\\r\\n")));
const oversized = await outcome(() => fetchHead(served.port, input("x".repeat(10000))));
releaseConnect();
const afterRelease = await outcome(() => fetchHead(served.port));
served.close();
console.log(JSON.stringify({ unguarded, beforeConnectGrant, granted, afterRelease, posted, oversized, seen }));
`;

test("the simulator screenshot server runs under the guard with a listen grant then a connect grant for its own port", async () => {
  const child = spawn(
    NODE,
    [
      "--import",
      bootstrap,
      "--input-type=module",
      "-e",
      SERVER_PROBE,
    ],
    {
      env: {
        GUARD_MODULE: guard,
        SIMULATOR_MODULE: new URL(
          "../../apps/worker/src/simulator-job.ts",
          import.meta.url,
        ).href,
        BAKERY_WORKER_NET_ALLOW: "",
        BAKERY_WORKER_RUN_ALLOW: NODE,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.on("data", (chunk) => err += chunk);
  assertEquals(
    await new Promise((resolve) => child.once("close", resolve)),
    0,
    err,
  );
  assertEquals(JSON.parse(out.trim().split("\n").at(-1)!), {
    unguarded: "refused",
    beforeConnectGrant: "refused",
    granted: "HTTP/1.1 200 OK",
    afterRelease: "refused",
    posted: "HTTP/1.1 200 OK",
    oversized: "HTTP/1.1 413 Payload Too Large",
    seen: [
      { method: "GET", token: null, body: "" },
      {
        method: "POST",
        token: "abc",
        body: '{"kind":"key","key":"back"}',
      },
    ],
  });
});
