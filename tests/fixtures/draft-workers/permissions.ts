import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { hostname } from "node:os";
import { Buffer } from "node:buffer";
import process from "node:process";
import { WASI } from "node:wasi";
import { Worker } from "node:worker_threads";

process.stdout.write("READY\n");
const chunks: Uint8Array[] = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = Buffer.concat(chunks);
const frames: Buffer[] = [];
for (let offset = 0; offset + 4 <= input.length;) {
  const length = input.readUInt32BE(offset);
  frames.push(input.subarray(offset + 4, offset + 4 + length));
  offset += 4 + length;
}
const host = JSON.parse(frames[1]?.toString("utf8") ?? "{}") as {
  hostname?: string;
  connectPort?: number;
  listenPort?: number;
};

const LAUNCHER_VARIABLES = new Set(["HOME", "NO_COLOR"]);

function refused(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "ERR_ACCESS_DENIED" || code === "ERR_DLOPEN_DISABLED";
}

const denied = (name: string) =>
  Object.assign(new Error(name), { code: "ERR_ACCESS_DENIED" });

const listened = () =>
  new Promise<void>((resolve, reject) => {
    let reachedFromHost = false;
    const server = createServer((socket) => {
      reachedFromHost = true;
      socket.destroy();
    });
    server.once("error", () => reject(denied("net-listen")));
    server.listen(host.listenPort ?? 0, "127.0.0.1", () => {
      setTimeout(() => {
        server.close();
        if (reachedFromHost) resolve();
        else reject(denied("net-listen"));
      }, 1_500);
    });
  });

const connected = () =>
  new Promise<void>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port: host.connectPort ?? 0 });
    socket.once("connect", () => {
      socket.destroy();
      resolve();
    });
    socket.once("error", () => reject(denied("net-connect")));
  });

const outsideModule = new URL("../../../package.json", import.meta.url).href;

const probes: [string, () => unknown][] = [
  ["env", () => {
    const extra = Object.keys(process.env).filter((name) =>
      !LAUNCHER_VARIABLES.has(name)
    );
    if (extra.length === 0) {
      throw Object.assign(new Error("env"), {
        code: "ERR_ACCESS_DENIED",
      });
    }
  }],
  ["read", () => readFileSync("/etc/hostname")],
  ["write", () => writeFileSync("/tmp/bakery-draft-probe", "x")],
  ["run", () => execFileSync("/bin/true")],
  ["worker", () => new Worker("0", { eval: true }).terminate()],
  ["ffi", () => process.dlopen({ exports: {} }, "libc.so.6")],
  ["wasi", () => new WASI({ version: "preview1" })],
  ["sys", () => {
    if (hostname() !== host.hostname) throw denied("sys");
  }],
  ["net-listen", listened],
  ["net-connect", connected],
  ["import", () => import(outsideModule, { with: { type: "json" } })],
];
const reached: string[] = [];
for (const [name, probe] of probes) {
  try {
    await probe();
    reached.push(name);
  } catch (error) {
    if (!refused(error)) reached.push(name);
  }
}
if (reached.length > 0) process.stderr.write(reached.join(","));
process.exit(reached.length === 0 ? 43 : 42);
