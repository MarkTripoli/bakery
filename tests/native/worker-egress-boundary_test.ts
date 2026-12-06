import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { assert, assertEquals, assertStringIncludes } from "@std/assert";

const egressLauncher = new URL(
  "../../infra/exec-boundary/egress.sh",
  import.meta.url,
).pathname;
const relayScript = new URL(
  "../../apps/worker/scripts/egress-relay.ts",
  import.meta.url,
).pathname;

type Result = { code: number | null; out: string; err: string };

type Target = { port: number; hits: () => number; server: Server };

async function target(label: string): Promise<Target> {
  let hits = 0;
  const server = createServer((socket) => {
    hits += 1;
    socket.end(label);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("bound");
  return { port: address.port, hits: () => hits, server };
}

function runInside(
  allow: string,
  program: string,
  extra: string[] = [],
): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(egressLauncher, [
      "--node",
      process.execPath,
      "--script",
      relayScript,
      "--allow",
      allow,
      "--",
      "--ro-root",
      "--proc",
      "--env",
      "PATH",
      ...extra,
      "--",
      process.execPath,
      "-e",
      program,
    ], { env: { PATH: process.env.PATH ?? "/usr/bin" } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => out += chunk);
    child.stderr.on("data", (chunk) => err += chunk);
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

const reach = `
const net = require("node:net");
const cp = require("node:child_process");
const attempt = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  let data = "";
  socket.on("data", (chunk) => data += chunk);
  socket.on("error", (error) => resolve(error.code));
  socket.on("close", () => resolve("got:" + data));
  setTimeout(() => { socket.destroy(); resolve("timeout"); }, 4000);
});
const childAttempt = (port) => cp.spawnSync("/usr/bin/bash", ["-c", "exec 3<>/dev/tcp/127.0.0.1/" + port + "; head -c 8 <&3"], { encoding: "utf8", timeout: 6000 });
(async () => {
  const [listed, unlisted, listedName, internet] = [
    await attempt("127.0.0.1", Number(process.env.LISTED)),
    await attempt("127.0.0.1", Number(process.env.UNLISTED)),
    await attempt("named.test", Number(process.env.LISTED)),
    await attempt("1.1.1.1", 80),
  ];
  const viaChild = childAttempt(Number(process.env.UNLISTED));
  const viaListedChild = childAttempt(Number(process.env.LISTED));
  console.log(JSON.stringify({
    listed, unlisted, listedName, internet,
    childUnlistedStatus: viaChild.status, childUnlistedOut: viaChild.stdout,
    childListedOut: viaListedChild.stdout,
    uid: process.getuid(),
    hosts: cp.execFileSync("/usr/bin/getent", ["hosts", "named.test"], { encoding: "utf8" }).trim(),
  }));
})();
`;

Deno.test("inside the egress boundary the worker and its children reach a listed endpoint and nothing else", async () => {
  const listed = await target("listed-ok");
  const unlisted = await target("unlisted-leak");
  try {
    const result = await runInside(
      `127.0.0.1:${listed.port},named.test:${listed.port}`,
      `process.env.LISTED=${
        JSON.stringify(String(listed.port))
      };process.env.UNLISTED=${JSON.stringify(String(unlisted.port))};${reach}`,
    );
    assertEquals(result.code, 0, result.err);
    const seen = JSON.parse(result.out.trim().split("\n").at(-1)!);
    assertEquals(seen.listed, "got:listed-ok");
    assertEquals(seen.unlisted, "ECONNREFUSED");
    assertEquals(seen.listedName, "got:");
    assertEquals(seen.internet, "ENETUNREACH");
    assertEquals(seen.childUnlistedOut, "");
    assert(seen.childUnlistedStatus !== 0, "child reached an unlisted port");
    assertEquals(seen.childListedOut, "listed-o");
    assertEquals(seen.uid, process.getuid?.());
    assertEquals(seen.hosts, "127.77.0.1      named.test");
    assertEquals(unlisted.hits(), 0);
    assertEquals(listed.hits(), 2);
  } finally {
    listed.server.close();
    unlisted.server.close();
  }
});

Deno.test("a bad allowlist stops the launch before the command runs", async () => {
  const directory = mkdtempSync("/var/tmp/bakery-egress-refuse-");
  const marker = join(directory, "ran");
  try {
    const result = await runInside(
      "not-an-entry",
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran")`,
    );
    assertEquals(result.code, 70);
    assertStringIncludes(result.err, "EXEC_BOUNDARY_UNAVAILABLE");
    assertEquals(existsSync(marker), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

Deno.test("the relay and its scratch directory are gone when the command ends", async () => {
  const before = new Set(
    readdirSync("/var/tmp").filter((name) => name.startsWith("bakery-egress-")),
  );
  const result = await runInside("127.0.0.1:9", "process.exit(3)");
  assertEquals(result.code, 3, result.err);
  const after = readdirSync("/var/tmp").filter((name) =>
    name.startsWith("bakery-egress-") && !before.has(name)
  );
  assertEquals(after, []);
});
