import { spawn, spawnSync } from "node:child_process";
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
const inThread = async (source, options) => {
  const { Worker } = await import("node:worker_threads");
  return codeOf(() => new Worker(source, options));
};
const cp = await import("node:child_process");
const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");
const codeOf = async (run) => {
  try {
    await run();
    return "allowed";
  } catch (error) {
    return error.code;
  }
};
const childSource = (port) => 'import net from "node:net"; try { net.connect(' + port + ', "127.0.0.1").on("error", () => undefined).destroy(); console.log("allowed"); } catch (error) { console.log(error.code); }';
const nodeArgs = (port) => ["--input-type=module", "-e", childSource(port)];
const waitFor = (child) => new Promise((resolve) => { let out = ""; child.stdout.on("data", (chunk) => out += chunk); child.once("close", () => resolve(out.trim())); });
const forkSource = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "net-guard-")), "child.mjs");
const forkNet = (port) => 'import net from "node:net"; try { net.connect(' + port + ', "127.0.0.1").on("error", () => undefined).destroy(); console.log("allowed"); } catch (error) { console.log(error.code); }';
fs.writeFileSync(forkSource, forkNet(otherPort));
const workerBody = 'import { parentPort, workerData } from "node:worker_threads"; import net from "node:net"; try { net.connect(workerData.port, "127.0.0.1").on("error", () => undefined).destroy(); parentPort.postMessage("allowed"); } catch (error) { parentPort.postMessage(error.code); }';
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
  runSpawnSync: await codeOf(() => cp.spawnSync("/bin/sh", ["-c", "true"])),
  runSpawn: await codeOf(() => cp.spawn("/bin/sh", ["-c", "true"])),
  runShellSpawn: await codeOf(() => cp.spawn("true", { shell: true })),
  runExec: await codeOf(() => cp.exec("true")),
  runExecSync: await codeOf(() => cp.execSync("true")),
  runExecFile: await codeOf(() => cp.execFile("/bin/ls")),
  runExecFileSync: await codeOf(() => cp.execFileSync("/bin/ls")),
  runUnlisted: await codeOf(() => cp.spawnSync("ls")),
  runListed: await codeOf(() => { if (cp.spawnSync("/usr/bin/true").status !== 0) throw new Error("true failed"); }),
  childSync: cp.spawnSync(process.execPath, nodeArgs(otherPort), { encoding: "utf8" }).stdout.trim(),
  childOwnEnv: cp.spawnSync(process.execPath, nodeArgs(otherPort), { encoding: "utf8", env: { BAKERY_WORKER_NET_ALLOW: "127.0.0.1:" + otherPort } }).stdout.trim(),
  childExecFileSync: cp.execFileSync(process.execPath, nodeArgs(otherPort), { encoding: "utf8" }).trim(),
  childAsync: await waitFor(cp.spawn(process.execPath, nodeArgs(otherPort))),
  childFork: await waitFor(cp.fork(forkSource, [], { silent: true, execArgv: [] })),
  childAllowed: cp.spawnSync(process.execPath, nodeArgs(allowedPort), { encoding: "utf8" }).stdout.trim(),
  bindingTcp: await codeOf(() => process.binding("tcp_wrap")),
  bindingUdp: await codeOf(() => process.binding("udp_wrap")),
  bindingSpawn: await codeOf(() => process.binding("spawn_sync")),
  dlopen: await codeOf(() => process.dlopen({ exports: {} }, "/nonexistent.node")),
  linkedBinding: await codeOf(() => process._linkedBinding("anything")),
  evalWorkerCjs: await inThread("const n = require('node:net'); n.connect(" + otherPort + ", '127.0.0.1')", { eval: true }),
  evalWorkerEsm: await inThread(workerBody, { eval: true, workerData: { port: otherPort } }),
  dataUrlWorker: await inThread(new URL("data:text/javascript," + encodeURIComponent(workerBody)), { workerData: { port: otherPort }, execArgv: [] }),
  execve: await codeOf(() => process.execve("/usr/bin/id", ["id", "-u"])),
  childExecve: cp.spawnSync(process.execPath, ["--input-type=module", "-e", 'try { process.execve("/usr/bin/id", ["id", "-u"]); } catch (error) { console.log(error.code); }'], { encoding: "utf8" }).stdout.trim(),
  inspectorOpen: await codeOf(async () => (await import("node:inspector")).open(0, "127.0.0.1")),
  inspectorPromisesOpen: await codeOf(async () => (await import("node:inspector/promises")).open(0, "127.0.0.1")),
  inspectorWait: await codeOf(async () => (await import("node:inspector")).waitForDebugger()),
  bindingWorker: await codeOf(() => process.binding("worker")),
  bindingInspector: await codeOf(() => process.binding("inspector")),
  debugProcess: await codeOf(() => process._debugProcess(process.pid)),
  sigusr1Child: cp.spawnSync(process.execPath, ["--input-type=module", "-e", 'console.log(process.execArgv.includes("--disable-sigusr1"))'], { encoding: "utf8" }).stdout.trim(),
  dnsLookupUnlisted: await codeOf(async () => (await import("node:dns")).lookup("exfil.example.test", () => undefined)),
  dnsPromisesLookupUnlisted: await codeOf(async () => (await import("node:dns")).promises.lookup("exfil.example.test")),
  dnsLookupLocalhost: await codeOf(async () => { await (await import("node:dns")).promises.lookup("localhost"); }),
  dnsResolve: await codeOf(() => import("node:dns").then((dns) => dns.resolve4("exfil.example.test", () => undefined))),
  dnsResolver: await codeOf(() => import("node:dns").then((dns) => new dns.Resolver())),
  dnsPromisesResolve: await codeOf(() => import("node:dns").then((dns) => dns.promises.resolveTxt("exfil.example.test"))),
  abstractUnix: await outcome(() => new Promise((resolve, reject) => { const s = net.connect("\\0bakery-abstract"); s.once("error", reject); s.once("connect", resolve); })),
  fetchLocalhost: await outcome(() => fetch("http://localhost:" + allowedPort + "/").catch((error) => { if (error.cause?.code === "ERR_NET_NOT_ALLOWED") throw error.cause; })),
  udpSend: await udp("send"),
  udpBind: await udp("bind"),
  udpConnect: await udp("connect"),
  threadFile: await inThread(forkSource, {}),
  threadOwnEnv: await inThread(forkSource, { env: { BAKERY_WORKER_NET_ALLOW: "127.0.0.1:" + otherPort } }),
  threadSharedEnv: await inThread(forkSource, { env: (await import("node:worker_threads")).SHARE_ENV }),
  threadNoExecArgv: await inThread(forkSource, { execArgv: [] }),
  childAllowWorkerArg: await codeOf(() => cp.spawnSync(process.execPath, ["--allow-worker", "-e", "1"])),
  childNoPermissionArg: await codeOf(() => cp.spawnSync(process.execPath, ["--no-permission", "-e", "1"])),
  childAllowNodeOptions: await codeOf(() => cp.spawnSync(process.execPath, ["-e", "1"], { env: { ...process.env, NODE_OPTIONS: "--allow-worker" } })),
  childForkAllowWorker: await codeOf(() => cp.fork(forkSource, [], { execArgv: ["--allow-worker"] })),
  childAsyncAllowWorker: await codeOf(() => cp.spawn(process.execPath, ["--allow-fs-write=/", "-e", "1"])),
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
  const child = spawn(process.execPath, ["--permission", "--allow-fs-read=*", "--allow-fs-write=*", "--allow-child-process", "--disable-warning=PERM0002", "--import", process.env.GUARD_BOOTSTRAP, "--input-type=module", "-e", code, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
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
const probed = await run(process.env.GUARD_PROBE, ["--", String(allowedPort), String(otherPort)], { BAKERY_WORKER_NET_ALLOW: "127.0.0.1:" + allowedPort + ",127.0.0.1:0,localhost:" + allowedPort, BAKERY_WORKER_RUN_ALLOW: process.execPath + ",/usr/bin/true" });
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
    process.execPath,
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
    runSpawnSync: "ERR_RUN_NOT_ALLOWED",
    runSpawn: "ERR_RUN_NOT_ALLOWED",
    runShellSpawn: "ERR_RUN_NOT_ALLOWED",
    runExec: "ERR_RUN_NOT_ALLOWED",
    runExecSync: "ERR_RUN_NOT_ALLOWED",
    runExecFile: "ERR_RUN_NOT_ALLOWED",
    runExecFileSync: "ERR_RUN_NOT_ALLOWED",
    runUnlisted: "ERR_RUN_NOT_ALLOWED",
    runListed: "allowed",
    childSync: "ERR_NET_NOT_ALLOWED",
    childOwnEnv: "ERR_NET_NOT_ALLOWED",
    childExecFileSync: "ERR_NET_NOT_ALLOWED",
    childAsync: "ERR_NET_NOT_ALLOWED",
    childFork: "ERR_NET_NOT_ALLOWED",
    childAllowed: "allowed",
    bindingTcp: "ERR_BINDING_NOT_ALLOWED",
    bindingUdp: "ERR_BINDING_NOT_ALLOWED",
    bindingSpawn: "ERR_BINDING_NOT_ALLOWED",
    dlopen: "ERR_BINDING_NOT_ALLOWED",
    linkedBinding: "ERR_BINDING_NOT_ALLOWED",
    evalWorkerCjs: "ERR_BINDING_NOT_ALLOWED",
    evalWorkerEsm: "ERR_BINDING_NOT_ALLOWED",
    dataUrlWorker: "ERR_BINDING_NOT_ALLOWED",
    execve: "ERR_BINDING_NOT_ALLOWED",
    childExecve: "ERR_BINDING_NOT_ALLOWED",
    inspectorOpen: "ERR_BINDING_NOT_ALLOWED",
    inspectorPromisesOpen: "ERR_BINDING_NOT_ALLOWED",
    inspectorWait: "ERR_BINDING_NOT_ALLOWED",
    bindingInspector: "ERR_BINDING_NOT_ALLOWED",
    debugProcess: "ERR_BINDING_NOT_ALLOWED",
    sigusr1Child: "true",
    dnsLookupUnlisted: "ERR_NET_NOT_ALLOWED",
    dnsPromisesLookupUnlisted: "ERR_NET_NOT_ALLOWED",
    dnsLookupLocalhost: "allowed",
    dnsResolve: "ERR_BINDING_NOT_ALLOWED",
    dnsResolver: "ERR_BINDING_NOT_ALLOWED",
    dnsPromisesResolve: "ERR_BINDING_NOT_ALLOWED",
    abstractUnix: "refused",
    fetchLocalhost: "allowed",
    udpSend: "refused",
    udpBind: "refused",
    udpConnect: "refused",
    threadFile: "ERR_BINDING_NOT_ALLOWED",
    threadOwnEnv: "ERR_BINDING_NOT_ALLOWED",
    threadSharedEnv: "ERR_BINDING_NOT_ALLOWED",
    threadNoExecArgv: "ERR_BINDING_NOT_ALLOWED",
    childAllowWorkerArg: "ERR_RUN_NOT_ALLOWED",
    childNoPermissionArg: "ERR_RUN_NOT_ALLOWED",
    childAllowNodeOptions: "ERR_RUN_NOT_ALLOWED",
    childForkAllowWorker: "ERR_RUN_NOT_ALLOWED",
    childAsyncAllowWorker: "ERR_RUN_NOT_ALLOWED",
    bindingWorker: "ERR_BINDING_NOT_ALLOWED",
    reassigned: "kept",
  });
  assertEquals(connectedToOther, false);
});

Deno.test("with no allowlist every connection is refused", async () => {
  const { closed } = await drive();
  assertEquals(closed.out.trim(), "ERR_NET_NOT_ALLOWED");
});

Deno.test("the permission flags make the engine refuse worker threads without the JS guard", () => {
  const probe =
    'try { new (require("node:worker_threads").Worker)("1", { eval: true }); console.log("started"); } catch (error) { console.log(error.code); }';
  const output = spawnSync(process.execPath, [
    "--permission",
    "--allow-fs-read=*",
    "--allow-fs-write=*",
    "--allow-child-process",
    "--disable-warning=PERM0002",
    "-e",
    probe,
  ], { encoding: "utf8" });
  assertEquals(output.stdout.trim(), "ERR_ACCESS_DENIED", output.stderr);
});
