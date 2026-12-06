import { spawn } from "node:child_process";
import { createServer } from "node:net";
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

Deno.test("an unlisted host or port is refused before any connection and the guard cannot be replaced", async () => {
  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const other = createServer();
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const allowedPort = (server.address() as { port: number }).port;
  const otherPort = (other.address() as { port: number }).port;
  let connectedToOther = false;
  other.on("connection", () => {
    connectedToOther = true;
  });
  try {
    const child = spawn(
      process.execPath,
      [
        "--import",
        bootstrap,
        "--input-type=module",
        "-e",
        PROBE,
        "--",
        String(allowedPort),
        String(otherPort),
      ],
      {
        env: {
          BAKERY_WORKER_NET_ALLOW: `127.0.0.1:${allowedPort},127.0.0.1:0`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => out += chunk);
    child.stderr.on("data", (chunk) => err += chunk);
    const code = await new Promise((resolve) => child.once("close", resolve));
    assertEquals(code, 0, err);
    assertEquals(JSON.parse(out.trim().split("\n").at(-1)!), {
      allowedHost: "allowed",
      otherPort: "refused",
      otherHost: "refused",
      fetchAllowed: "allowed",
      fetchOther: "refused",
      fetchUnlistedHost: "refused",
      listenAllowed: "allowed",
      listenOther: "refused",
      localPath: "failed:ENOENT",
      reassigned: "kept",
    });
    assertEquals(connectedToOther, false);
  } finally {
    server.close();
    other.close();
  }
});

Deno.test("with no allowlist every connection is refused", async () => {
  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const child = spawn(
      process.execPath,
      [
        "--import",
        bootstrap,
        "--input-type=module",
        "-e",
        `import net from "node:net"; try { net.connect(${port}, "127.0.0.1"); console.log("allowed"); } catch (e) { console.log(e.code); }`,
      ],
      { env: {}, stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    child.stdout.on("data", (chunk) => out += chunk);
    await new Promise((resolve) => child.once("close", resolve));
    assertEquals(out.trim(), "ERR_NET_NOT_ALLOWED");
  } finally {
    server.close();
  }
});
