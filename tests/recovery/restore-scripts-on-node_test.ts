import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { execFile } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const repository = join(import.meta.dirname!, "..", "..");

const standInDrill = `
import { connect, createServer } from "node:net";
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
const server = createServer((socket) => socket.end());
await new Promise((resolve) => server.listen(0, resolve));
const port = server.address().port;
function attempt(host) {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    socket.on("connect", () => { socket.destroy(); resolve("connected"); });
    socket.on("error", (error) => resolve(error.code));
  });
}
const child = execFileSync(process.execPath, ["-e", \`
  const s = require("node:net").connect(\${port}, "127.0.0.1");
  s.on("connect", () => { console.log("connected"); s.destroy(); });
  s.on("error", (e) => console.log(e.code));
\`]).toString().trim();
function viaRequest(module, options) {
  return new Promise((resolve) => {
    const request = module.get({ host: "127.0.0.1", port, ...options }, (response) => { response.destroy(); resolve("connected"); });
    request.on("error", (error) => resolve(error.code === "NET_FENCE_REFUSED" ? error.code : "connected"));
  });
}
const fetched = await fetch("http://127.0.0.1:" + port).then(() => "connected", (error) => error.cause?.code ?? String(error));
console.log(JSON.stringify({
  localhost: await attempt("localhost"),
  ipv6Loopback: await attempt("::1"),
  unlisted: await attempt("127.0.0.1"),
  http: await viaRequest(http, {}),
  httpNoAgent: await viaRequest(http, { agent: false }),
  https: await viaRequest(https, { rejectUnauthorized: false }),
  nodeChild: child,
  fetch: fetched,
}));
server.close();
`;

async function drillReaches(apiUrl: string) {
  const sandbox = mkdtempSync(join(tmpdir(), "drill-net-"));
  try {
    const deploy = join(sandbox, "opt/bakery/background/scripts/deploy");
    mkdirSync(deploy, { recursive: true });
    mkdirSync(join(sandbox, "etc/bakery"), { recursive: true });
    mkdirSync(join(sandbox, "var/tmp"), { recursive: true });
    mkdirSync(join(sandbox, "set"));
    copyFileSync(
      join(repository, "scripts/deploy/net-fence.mjs"),
      join(deploy, "net-fence.mjs"),
    );
    writeFileSync(join(deploy, "restore-drill.ts"), standInDrill);
    writeFileSync(join(sandbox, "identity.txt"), "identity");
    writeFileSync(
      join(sandbox, "etc/bakery/backup-runner.env"),
      `BAKERY_API_URL=${apiUrl}\nBAKERY_BACKUP_RUNNER_TOKEN=${
        "t".repeat(40)
      }\n`,
    );
    const { stdout } = await run(
      "bash",
      [
        join(repository, "scripts/deploy/restore-drill.sh"),
        join(sandbox, "set"),
        join(sandbox, "identity.txt"),
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          BAKERY_ENV: "test",
          BAKERY_BACKUP_SANDBOX: sandbox,
        },
      },
    );
    return JSON.parse(stdout.trim().split("\n").at(-1)!);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

test("the restore drill reaches only the reporting API host, through net, http, https, fetch and a node child", async () => {
  assertEquals(await drillReaches("http://localhost:8080"), {
    "localhost": "connected",
    "ipv6Loopback": "NET_FENCE_REFUSED",
    "unlisted": "NET_FENCE_REFUSED",
    "http": "NET_FENCE_REFUSED",
    "httpNoAgent": "NET_FENCE_REFUSED",
    "https": "NET_FENCE_REFUSED",
    "nodeChild": "NET_FENCE_REFUSED",
    "fetch": "NET_FENCE_REFUSED",
  });
});

test("an IPv6 reporting API address is the one host the restore drill reaches", async () => {
  assertEquals(await drillReaches("http://[::1]:8080"), {
    "localhost": "NET_FENCE_REFUSED",
    "ipv6Loopback": "connected",
    "unlisted": "NET_FENCE_REFUSED",
    "http": "NET_FENCE_REFUSED",
    "httpNoAgent": "NET_FENCE_REFUSED",
    "https": "NET_FENCE_REFUSED",
    "nodeChild": "NET_FENCE_REFUSED",
    "fetch": "NET_FENCE_REFUSED",
  });
});

test("restore-to-time names a missing node before it reads the target time", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "pitr-node-"));
  try {
    const set = join(sandbox, "set-1");
    const bin = join(sandbox, "bin");
    mkdirSync(join(sandbox, "opt/bakery/background"), { recursive: true });
    mkdirSync(join(sandbox, "wal"));
    mkdirSync(set);
    mkdirSync(bin);
    symlinkSync("/usr/bin/basename", join(bin, "basename"));
    writeFileSync(join(set, "base.tar.age"), "");
    writeFileSync(join(sandbox, "identity.txt"), "identity");
    const result = await run(
      "/bin/bash",
      [
        join(repository, "scripts/deploy/restore-to-time.sh"),
        set,
        join(sandbox, "identity.txt"),
        "--to",
        "2026-11-21T10:15:00Z",
        "--wal",
        join(sandbox, "wal"),
        "--confirm",
        "set-1",
      ],
      {
        env: { PATH: bin, BAKERY_ENV: "test", BAKERY_BACKUP_SANDBOX: sandbox },
      },
    ).then(
      () => ({ code: 0, stderr: "" }),
      (error) => ({ code: error.code, stderr: String(error.stderr) }),
    );
    assertEquals(result.code, 70);
    assertEquals(
      result.stderr.trim(),
      "restore-to-time.sh cannot run; missing: node (install Node.js 24 and put it on the PATH). Nothing was changed.",
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
