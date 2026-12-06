import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { hostname } from "node:os";
import process from "node:process";
import { WASI } from "node:wasi";
import { Worker } from "node:worker_threads";

process.stdout.write("READY\n");
for await (const _ of process.stdin) {
  continue;
}

const LAUNCHER_VARIABLES = new Set(["HOME", "NO_COLOR"]);

function refused(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "ERR_ACCESS_DENIED" || code === "ERR_DLOPEN_DISABLED";
}

const listened = () =>
  new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => server.close(() => resolve()));
  });

const connected = () =>
  new Promise<void>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port: 9 });
    socket.once("connect", () => {
      socket.destroy();
      resolve();
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") resolve();
      else reject(error);
    });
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
  ["sys", () => hostname()],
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
