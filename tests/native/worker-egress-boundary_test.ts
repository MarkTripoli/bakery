import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { connect, createServer, type Server } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "../helpers/assert.ts";
import { serveOuterRelay } from "../../apps/worker/src/egress.ts";
import { launchPlan } from "../helpers/worker-launch-plan.ts";
import { test } from "node:test";
import process from "node:process";

const egressLauncher = new URL(
  "../../infra/exec-boundary/egress.sh",
  import.meta.url,
).pathname;
const relayScript = new URL(
  "../../apps/worker/scripts/egress-relay.ts",
  import.meta.url,
).pathname;

const EGRESS_SCRATCH = "/tmp";

type Result = { code: number | null; out: string; err: string };

type Target = { port: number; hits: () => number; server: Server };

const TOKEN = `probe-${randomUUID()}`;

async function target(label: string): Promise<Target> {
  let hits = 0;
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      if (!chunk.toString().includes(TOKEN)) return;
      hits += 1;
      socket.end(label);
    });
    socket.on("error", () => socket.destroy());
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
  bwrap?: string,
): Promise<Result> {
  const bwrapFlags = bwrap === undefined ? [] : ["--bwrap", bwrap];
  return new Promise((resolve) => {
    const child = spawn(egressLauncher, [
      ...bwrapFlags,
      "--node",
      process.execPath,
      "--script",
      relayScript,
      "--allow",
      allow,
      "--",
      ...bwrapFlags,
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
  const socket = net.connect({ host, port }, () => socket.write(process.env.TOKEN + "\\n"));
  let data = "";
  socket.on("data", (chunk) => data += chunk);
  socket.on("error", (error) => resolve(error.code));
  socket.on("close", () => resolve("got:" + data));
  setTimeout(() => { socket.destroy(); resolve("timeout"); }, 4000);
});
const childAttempt = (port) => cp.spawnSync("/usr/bin/bash", ["-c", "exec 3<>/dev/tcp/127.0.0.1/" + port + "; echo " + process.env.TOKEN + " >&3; head -c 8 <&3"], { encoding: "utf8", timeout: 6000 });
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

test("inside the egress boundary the worker and its children reach a listed endpoint and nothing else", async () => {
  const listed = await target("listed-ok");
  const unlisted = await target("unlisted-leak");
  try {
    const result = await runInside(
      `127.0.0.1:${listed.port},named.test:${listed.port}`,
      `process.env.TOKEN=${JSON.stringify(TOKEN)};process.env.LISTED=${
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

test("a listed name the host resolver also knows still resolves to its planned loopback address", async () => {
  const name = hostname().toLowerCase();
  const result = await runInside(
    `${name}:443`,
    `console.log(require("node:child_process").execFileSync("/usr/bin/getent", ["ahosts", ${
      JSON.stringify(name)
    }], { encoding: "utf8" }).split("\\n")[0].split(/\\s+/)[0]);`,
  );
  assertEquals(result.code, 0, result.err);
  assertEquals(result.out.trim(), "127.77.0.1");
});

function ownBwrap(): { directory: string; path: string; log: string } {
  const directory = mkdtempSync("/var/tmp/bakery-own-bwrap-");
  const path = join(directory, "bwrap");
  const log = join(directory, "uses");
  writeFileSync(
    path,
    `#!/bin/sh\necho used >>${log}\nexec /usr/bin/bwrap "$@"\n`,
  );
  chmodSync(path, 0o700);
  return { directory, path, log };
}

const stepSandbox = `
const cp = require("node:child_process");
const step = cp.spawnSync("/usr/bin/bwrap", ["--unshare-user", "--unshare-pid", "--unshare-net", "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", "/usr/bin/echo", "step ran"], { encoding: "utf8" });
console.log(step.status + " " + step.stdout.trim() + step.stderr.trim());
`;

test("under the worker's own Bubblewrap copy a step sandbox starts inside the boundary", async () => {
  const copy = ownBwrap();
  try {
    const result = await runInside(
      "127.0.0.1:9",
      stepSandbox,
      [],
      copy.path,
    );
    assertEquals(result.code, 0, result.err);
    assertEquals(result.out.trim(), "0 step ran", result.err);
    assert(
      readFileSync(copy.log, "utf8").split("\n").filter(Boolean).length >= 3,
    );
  } finally {
    rmSync(copy.directory, { recursive: true, force: true });
  }
});

test("under the worker's own Bubblewrap copy TERM still reaches the command so it can drain", async () => {
  const copy = ownBwrap();
  const child = spawn(egressLauncher, [
    "--bwrap",
    copy.path,
    "--node",
    process.execPath,
    "--script",
    relayScript,
    "--allow",
    "127.0.0.1:9",
    "--",
    "--bwrap",
    copy.path,
    "--ro-root",
    "--proc",
    "--",
    "/usr/bin/bash",
    "-c",
    'trap "echo drained; exit 9" TERM; echo ready; while :; do read -t 0.2 line || true; done',
  ], { env: {}, stdio: ["pipe", "pipe", "pipe"] });
  try {
    let out = "";
    let err = "";
    child.stderr.on("data", (chunk) => err += chunk);
    const closed = new Promise<number | null>((resolve) =>
      child.on("close", resolve)
    );
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (out.includes("ready")) resolve();
      });
      closed.then(() => reject(new Error(err)));
    });
    child.kill("SIGTERM");
    assertEquals(await closed, 9, err);
    assertStringIncludes(out, "drained");
  } finally {
    child.kill("SIGKILL");
    rmSync(copy.directory, { recursive: true, force: true });
  }
});

test("a --bwrap that is not there stops the launch before the command runs", async () => {
  const result = await runInside(
    "127.0.0.1:9",
    "console.log('ran')",
    [],
    "/nonexistent/bwrap",
  );
  assertEquals(result.code, 70, result.err);
  assertEquals(result.out, "");
});

test("a bad allowlist stops the launch before the command runs", async () => {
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

test("the relay and its scratch directory are gone when the command ends", async () => {
  const before = new Set(
    readdirSync(EGRESS_SCRATCH).filter((name) =>
      name.startsWith("bakery-egress-")
    ),
  );
  const result = await runInside("127.0.0.1:9", "process.exit(3)");
  assertEquals(result.code, 3, result.err);
  const after = readdirSync(EGRESS_SCRATCH).filter((name) =>
    name.startsWith("bakery-egress-") && !before.has(name)
  );
  assertEquals(after, []);
});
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

test("the outside relay dials only an exactly listed endpoint", async () => {
  const listed = await target("served");
  const unlisted = await target("leaked");
  const directory = mkdtempSync(join(tmpdir(), "bakery-egress-relay-"));
  const socketPath = join(directory, "relay.sock");
  const relay = serveOuterRelay(socketPath, [
    { host: "127.0.0.1", port: listed.port },
  ]);
  await new Promise<void>((resolve) => relay.on("listening", () => resolve()));
  try {
    assertEquals(
      await ask(socketPath, `127.0.0.1:${listed.port}\n${TOKEN}\n`),
      "served",
    );
    assertEquals(
      await ask(socketPath, `127.0.0.1:${unlisted.port}\n${TOKEN}\n`),
      "",
    );
    assertEquals(
      await ask(socketPath, `localhost:${listed.port}\n${TOKEN}\n`),
      "",
    );
    assertEquals(await ask(socketPath, "x".repeat(400)), "");
    assertEquals([listed.hits(), unlisted.hits()], [1, 0]);
  } finally {
    relay.close();
    listed.server.close();
    unlisted.server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
const gatewayProgram = `
const net = require("node:net");
const secret = (seed) => Buffer.alloc(32, seed).toString("base64url");
const register = (nonce, token) => new Promise((resolve) => {
  const socket = net.connect({ host: "127.77.255.254", port: 7443 });
  let reply = "";
  socket.on("connect", () => socket.write("register " + nonce + " " + token + "\\n"));
  socket.on("error", (error) => resolve(error.code));
  socket.on("data", (chunk) => reply += chunk);
  socket.on("close", () => resolve(reply));
  setTimeout(() => { socket.destroy(); resolve("timeout"); }, 4000);
});
(async () => {
  const nonce = process.env.BAKERY_WORKER_GATEWAY_NONCE;
  console.log(JSON.stringify({
    nonceLength: nonce === undefined ? 0 : nonce.length,
    wrong: await register(secret(1), secret(7)),
    first: await register(nonce, secret(7)),
    again: await register(nonce, secret(8)),
  }));
})();
`;

test("the worker's relay hands its gateway nonce only to the worker and accepts a registration again with it", async () => {
  const result = await runInside("127.77.255.254:7443", gatewayProgram, [
    "--env",
    "BAKERY_WORKER_GATEWAY_NONCE",
  ]);
  assertEquals(result.code, 0, result.err);
  const seen = JSON.parse(result.out.trim().split("\n").at(-1)!);
  assertEquals(seen.nonceLength, 43);
  assertEquals(seen.wrong, "");
  assertEquals(seen.first, "ok\n");
  assertEquals(seen.again, "ok\n");
});

const REPOSITORY = new URL("../../", import.meta.url).pathname;

test(
  "the egress boundary starts inside the worker image under the compose security options",
  { skip: process.env.BAKERY_TEST_DOCKER !== "1" },
  async () => {
    const tag = "bakery-worker-egress-test:local";
    const run = (args: string[]): Promise<Result> =>
      new Promise((resolve) => {
        const child = spawn("docker", args, { cwd: REPOSITORY });
        let out = "";
        let err = "";
        child.stdout.on("data", (chunk) => out += chunk);
        child.stderr.on("data", (chunk) => err += chunk);
        child.on("close", (code) => resolve({ code, out, err }));
      });
    const build = await run([
      "build",
      "-q",
      "-f",
      "apps/worker/Dockerfile",
      "-t",
      tag,
      ".",
    ]);
    assertEquals(build.code, 0, build.err);
    try {
      const inside = `
const net = require("node:net");
console.log("uid " + process.getuid());
console.log(require("node:fs").readFileSync("/etc/hosts", "utf8"));
net.connect({ host: "1.1.1.1", port: 80 }).on("error", (error) => {
  console.log("internet " + error.code);
  process.exit(0);
});
setTimeout(() => process.exit(1), 4000);`;
      const result = await run([
        "run",
        "--rm",
        "--cap-drop",
        "ALL",
        "--cap-add",
        "CHOWN",
        "--cap-add",
        "SETUID",
        "--cap-add",
        "SETGID",
        "--security-opt",
        "no-new-privileges:true",
        "--security-opt",
        "seccomp=./infra/exec-boundary/seccomp.json",
        "--security-opt",
        "systempaths=unconfined",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev",
        "-v",
        `${REPOSITORY}apps/worker:/workspace/apps/worker:ro`,
        "-v",
        `${REPOSITORY}infra/exec-boundary:/workspace/infra/exec-boundary:ro`,
        tag,
        "setpriv",
        "--reuid=1000",
        "--regid=1000",
        "--clear-groups",
        "bash",
        "/workspace/infra/exec-boundary/egress.sh",
        "--node",
        "/usr/local/bin/node",
        "--script",
        "/workspace/apps/worker/scripts/egress-relay.ts",
        "--allow",
        "api.example.com:443",
        "--",
        "--ro-root",
        "--proc",
        "--env",
        "PATH",
        "--",
        "/usr/local/bin/node",
        "-e",
        inside,
      ]);
      assertEquals(result.code, 0, result.err);
      assertStringIncludes(result.out, "uid 1000");
      assertStringIncludes(result.out, "127.77.0.1 api.example.com");
      assertStringIncludes(result.out, "internet ENETUNREACH");
    } finally {
      await run(["rmi", "-f", tag]);
    }
  },
);
test("the worker launch plan leaves no host socket and no name resolution inside the egress boundary", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "bakery-egress-plan-"));
  try {
    const plan = launchPlan({
      PATH: process.env.PATH ?? "/usr/bin",
      HOME: scratch,
      BAKERY_SERVER_URL: "http://127.0.0.1:8000",
      BAKERY_WORKER_STATE_DIR: join(scratch, "state"),
      BAKERY_WORKER_CAPABILITIES: "git",
    });
    const separator = plan.argv.indexOf("--");
    const flags = plan.argv.slice(1, separator);
    const program = `
const cp = require("node:child_process");
const dns = require("node:dns");
const sockets = cp.spawnSync("/usr/bin/find", ["/run", "/var/run", "-type", "s"], { encoding: "utf8" }).stdout.trim();
dns.lookup("probe-${randomUUID()}.example.com", (error, address) => {
  console.log(JSON.stringify({ sockets, resolved: error ? error.code : address }));
});`;
    const result = await new Promise<Result>((resolve) => {
      const child = spawn(egressLauncher, [
        "--node",
        process.execPath,
        "--script",
        relayScript,
        "--allow",
        "127.0.0.1:9",
        "--",
        ...flags,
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
    assertEquals(result.code, 0, result.err);
    const seen = JSON.parse(result.out.trim().split("\n").at(-1)!);
    assertEquals(seen.sockets, "");
    assert(
      seen.resolved === "EAI_AGAIN" || seen.resolved === "ENOTFOUND",
      `name resolved inside the boundary: ${seen.resolved}`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
