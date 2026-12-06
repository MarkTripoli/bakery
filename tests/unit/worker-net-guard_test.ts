import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assertEquals } from "@std/assert";
import {
  isNetAllowed,
  parseNetAllowlist,
} from "../../apps/worker/src/net-guard.ts";

const bootstrap = fileURLToPath(
  new URL("../../apps/worker/src/net-guard-bootstrap.ts", import.meta.url),
);

const PROBE = `
const net = await import("node:net");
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
const [allowedPort, otherPort] = process.argv.slice(1).map(Number);
const udp = (method) => outcome(async () => {
  const dgram = await import("node:dgram");
  const socket = dgram.createSocket("udp4");
  try {
    if (method === "send") socket.send("x", 9, "127.0.0.1");
    else if (method === "bind") socket.bind(0);
    else socket.connect(9, "127.0.0.1");
  } finally {
    socket.close();
  }
});
const inThread = async (port, extra) => {
  const { Worker } = await import("node:worker_threads");
  const source = 'const { parentPort, workerData } = await import("node:worker_threads"); const net = await import("node:net"); try { net.connect(workerData.port, "127.0.0.1").on("error", () => undefined).destroy(); parentPort.postMessage("allowed"); } catch (error) { parentPort.postMessage(error.code); }';
  const worker = new Worker(source, { eval: true, workerData: { port }, ...extra });
  const code = await new Promise((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); });
  await worker.terminate();
  return code;
};
const reassigned = (() => {
  try {
    net.Socket.prototype.connect = () => undefined;
    return net.Socket.prototype.connect.name === "" ? "replaced" : "kept";
  } catch {
    return "kept";
  }
})();
console.log(JSON.stringify({
  allowedHost: await outcome(() => reach("127.0.0.1", allowedPort)),
  otherPort: await outcome(() => reach("127.0.0.1", otherPort)),
  otherHost: await outcome(() => reach("192.0.2.1", 443)),
  fetchAllowed: await outcome(() => fetch("http://127.0.0.1:" + allowedPort + "/").catch((error) => { if (error.cause?.code === "ERR_NET_NOT_ALLOWED") throw error.cause; })),
  fetchOther: await outcome(() => fetch("http://127.0.0.1:" + otherPort + "/").catch((error) => { throw error.cause ?? error; })),
  fetchUnlistedHost: await outcome(() => fetch("http://192.0.2.1/").catch((error) => { throw error.cause ?? error; })),
  listenAllowed: await outcome(() => listen("127.0.0.1", 0)),
  listenOther: await outcome(() => listen("127.0.0.1", 9)),
  localPath: await outcome(() => new Promise((resolve, reject) => { const s = net.connect("/nonexistent.sock"); s.once("error", reject); })),
  udpSend: await udp("send"),
  udpBind: await udp("bind"),
  udpConnect: await udp("connect"),
  threadAllowed: await inThread(allowedPort),
  threadOther: await inThread(otherPort),
  threadOtherNoExecArgv: await inThread(otherPort, { execArgv: [] }),
  threadOtherOwnEnv: await inThread(otherPort, { env: { BAKERY_WORKER_NET_ALLOW: "127.0.0.1:" + otherPort } }),
  threadOtherSharedEnv: await inThread(otherPort, { env: (await import("node:worker_threads")).SHARE_ENV }),
  reassigned,
}));
`;

Deno.test("the allowlist parser keeps host and port, and rejects a malformed entry", () => {
  const allowed = parseNetAllowlist("Example.test:443, [::1]:80,127.0.0.1:0");
  assertEquals(
    isNetAllowed(allowed, { host: "example.test", port: 443 }),
    true,
  );
  assertEquals(isNetAllowed(allowed, { host: "::1", port: 80 }), true);
  assertEquals(isNetAllowed(allowed, { host: "127.0.0.1", port: 0 }), true);
  assertEquals(
    isNetAllowed(allowed, { host: "example.test", port: 80 }),
    false,
  );
  assertEquals(isNetAllowed(allowed, { host: "other.test", port: 443 }), false);
  assertEquals(parseNetAllowlist(undefined), []);
  let failure = "";
  try {
    parseNetAllowlist("no-port");
  } catch (error) {
    failure = (error as Error).message;
  }
  assertEquals(failure, "NET_ALLOWLIST_ENTRY_INVALID no-port");
});

const DRIVER = `
import { spawn } from "node:child_process";
import { createServer } from "node:net";
const listening = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const run = (code, args, env) => new Promise((resolve) => {
  const child = spawn(process.execPath, ["--import", process.env.GUARD_BOOTSTRAP, "--input-type=module", "-e", code, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.on("data", (chunk) => err += chunk);
  child.once("close", (status) => resolve({ status, out, err }));
});
const server = createServer((socket) => socket.end());
const other = createServer();
await listening(server);
await listening(other);
const allowedPort = server.address().port;
const otherPort = other.address().port;
let connectedToOther = false;
other.on("connection", () => { connectedToOther = true; });
const probed = await run(process.env.GUARD_PROBE, ["--", String(allowedPort), String(otherPort)], { BAKERY_WORKER_NET_ALLOW: "127.0.0.1:" + allowedPort + ",127.0.0.1:0" });
const closed = await run(
  'import net from "node:net"; try { net.connect(' + allowedPort + ', "127.0.0.1"); console.log("allowed"); } catch (e) { console.log(e.code); }',
  [],
  {},
);
server.close();
other.close();
console.log(JSON.stringify({ probed, closed, connectedToOther }));
`;

async function drive(): Promise<{
  probed: { status: number; out: string; err: string };
  closed: { status: number; out: string; err: string };
  connectedToOther: boolean;
}> {
  const child = spawn(
    "node",
    ["--input-type=module", "-e", DRIVER],
    {
      env: { GUARD_BOOTSTRAP: bootstrap, GUARD_PROBE: PROBE },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.on("data", (chunk) => err += chunk);
  const code = await new Promise((resolve) => child.once("close", resolve));
  assertEquals(code, 0, err);
  return JSON.parse(out.trim().split("\n").at(-1)!);
}

Deno.test("an unlisted host or port is refused before any connection and the guard cannot be replaced", async () => {
  const { probed, connectedToOther } = await drive();
  assertEquals(probed.status, 0, probed.err);
  assertEquals(JSON.parse(probed.out.trim().split("\n").at(-1)!), {
    allowedHost: "allowed",
    otherPort: "refused",
    otherHost: "refused",
    fetchAllowed: "allowed",
    fetchOther: "refused",
    fetchUnlistedHost: "refused",
    listenAllowed: "allowed",
    listenOther: "refused",
    localPath: "failed:ENOENT",
    udpSend: "refused",
    udpBind: "refused",
    udpConnect: "refused",
    threadAllowed: "allowed",
    threadOther: "ERR_NET_NOT_ALLOWED",
    threadOtherNoExecArgv: "ERR_NET_NOT_ALLOWED",
    threadOtherOwnEnv: "ERR_NET_NOT_ALLOWED",
    threadOtherSharedEnv: "ERR_NET_NOT_ALLOWED",
    reassigned: "kept",
  });
  assertEquals(connectedToOther, false);
});

Deno.test("with no allowlist every connection is refused", async () => {
  const { closed } = await drive();
  assertEquals(closed.out.trim(), "ERR_NET_NOT_ALLOWED");
});
