import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  createCheckNetwork,
  prepareCheckCache,
} from "../../apps/worker/src/check-network.ts";

type Target = { port: number; hits: () => number; server: Server };

const TOKEN = `probe-${randomUUID()}`;
const REACHABLE_HOST = "reach.example.test";
const OTHER_HOST = "other.example.test";
const WORKER_STATE_DIRECTORY_LENGTH = 64;
const UNIX_SOCKET_PATH_MAX = 107;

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

const probe = `
const net = require("node:net");
const fs = require("node:fs");
const attempt = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port }, () => socket.write(process.env.TOKEN + "\\n"));
  let data = "";
  socket.on("data", (chunk) => data += chunk);
  socket.on("error", (error) => resolve(error.code));
  socket.on("close", () => resolve("got:" + data));
  setTimeout(() => { socket.destroy(); resolve("timeout"); }, 4000);
});
const listing = (path) => { try { return fs.readdirSync(path); } catch (error) { return error.code; } };
(async () => {
  fs.writeFileSync(process.env.npm_config_cache + "/written", "kept");
  console.log(JSON.stringify({
    reachable: await attempt(process.env.REACHABLE, 443),
    other: await attempt(process.env.OTHER, 443),
    loopback: await attempt("127.0.0.1", Number(process.env.LISTED)),
    internet: await attempt("1.1.1.1", 443),
    gateway: await attempt("127.77.255.254", 7443),
    state: listing(process.env.STATE),
    cacheEnvironment: [process.env.npm_config_cache, process.env.XDG_CACHE_HOME, process.env.DENO_DIR],
  }));
})();
`;

type Fixture = {
  root: string;
  state: string;
  attemptRoot: string;
  worktree: string;
  repository: string;
  cache: Awaited<ReturnType<typeof prepareCheckCache>>;
};

async function fixture(): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "bakery-check-network-"));
  const state = join(
    root,
    "s".repeat(Math.max(1, WORKER_STATE_DIRECTORY_LENGTH - root.length - 1)),
  );
  mkdirSync(state);
  writeFileSync(join(state, "registration.json"), "secret");
  const attemptRoot = join(state, "checks", randomUUID());
  const worktree = join(attemptRoot, "worktree");
  const repository = mkdtempSync(join(tmpdir(), "bakery-check-repository-"));
  for (const directory of ["worktree", "home", "tmp"]) {
    mkdirSync(join(attemptRoot, directory), { recursive: true });
  }
  const cache = await prepareCheckCache(state, {
    repositoryId: randomUUID(),
    revision: "b".repeat(40),
    baseSha: "a".repeat(40),
  });
  return { root, state, attemptRoot, worktree, repository, cache };
}

type Result = { code: number | null; out: string; err: string };

async function runProbe(
  hosts: readonly string[],
  listed: Target,
  dial: (token: string, host: string, port: number) => Promise<Socket>,
): Promise<{ result: Result; setup: Fixture }> {
  const setup = await fixture();
  const network = createCheckNetwork({
    stateDir: setup.state,
    gateway: false,
    dial,
  });
  const session = await network.open({
    hosts,
    attemptRoot: setup.attemptRoot,
    worktree: setup.worktree,
    cacheDirectory: setup.cache.directory,
    repository: setup.repository,
  });
  const environment = {
    HOME: join(setup.attemptRoot, "home"),
    TMPDIR: join(setup.attemptRoot, "tmp"),
    ...setup.cache.environment,
    TOKEN,
    REACHABLE: REACHABLE_HOST,
    OTHER: OTHER_HOST,
    LISTED: String(listed.port),
    STATE: setup.state,
  };
  const launch = session.launch(
    [process.execPath, "-e", probe],
    environment,
  );
  const result = await new Promise<Result>((resolve) => {
    const child = spawn(launch.executable, [...launch.args], {
      cwd: setup.worktree,
      env: { PATH: process.env.PATH ?? "/usr/bin", ...environment },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => out += chunk);
    child.stderr.on("data", (chunk) => err += chunk);
    child.on("close", (code) => resolve({ code, out, err }));
  });
  await session.close();
  return { result, setup };
}

function cleanup(setup: Fixture): void {
  rmSync(setup.root, { recursive: true, force: true });
  rmSync(setup.repository, { recursive: true, force: true });
}

test("a check with listed hosts reaches only those hosts on 443 and nothing else", async () => {
  const listed = await target("listed-ok");
  const unlisted = await target("unlisted-leak");
  const dialed: string[] = [];
  const dial = (_token: string, host: string, port: number) => {
    dialed.push(`${host}:${port}`);
    return Promise.resolve(
      connect({
        host: "127.0.0.1",
        port: host === REACHABLE_HOST ? listed.port : unlisted.port,
      }),
    );
  };
  const { result, setup } = await runProbe([REACHABLE_HOST], listed, dial);
  try {
    assert(
      join(setup.attemptRoot, "tmp", "bakery-egress-XXXXXXXX", "relay.sock")
        .length > UNIX_SOCKET_PATH_MAX,
    );
    assertEquals(result.code, 0, result.err);
    const seen = JSON.parse(result.out.trim().split("\n").at(-1)!);
    assertEquals(seen.reachable, "got:listed-ok");
    assert(["ENOTFOUND", "EAI_AGAIN"].includes(seen.other), seen.other);
    assertEquals(seen.loopback, "ECONNREFUSED");
    assertEquals(seen.internet, "ENETUNREACH");
    assertEquals(seen.gateway, "ECONNREFUSED");
    assertEquals(seen.state.includes("registration.json"), false);
    assertEquals(dialed, [`${REACHABLE_HOST}:443`]);
    assertEquals(listed.hits(), 1);
    assertEquals(unlisted.hits(), 0);
    assertEquals(
      readFileSync(join(setup.cache.directory, "npm", "written"), "utf8"),
      "kept",
    );
    assertEquals(seen.cacheEnvironment, [
      setup.cache.environment.npm_config_cache,
      setup.cache.environment.XDG_CACHE_HOME,
      setup.cache.environment.DENO_DIR,
    ]);
  } finally {
    listed.server.close();
    unlisted.server.close();
    cleanup(setup);
  }
});

test("a check with no hosts has no route anywhere and never asks the gateway", async () => {
  const listed = await target("listed-leak");
  const dialed: string[] = [];
  const dial = (_token: string, host: string, port: number) => {
    dialed.push(`${host}:${port}`);
    return Promise.resolve(connect({ host: "127.0.0.1", port: listed.port }));
  };
  const { result, setup } = await runProbe([], listed, dial);
  try {
    assertEquals(result.code, 0, result.err);
    const seen = JSON.parse(result.out.trim().split("\n").at(-1)!);
    for (
      const name of ["reachable", "other", "loopback", "internet", "gateway"]
    ) {
      assert(
        !String(seen[name]).startsWith("got:") && seen[name] !== "timeout",
        `${name} reached something: ${seen[name]}`,
      );
    }
    assertEquals(dialed, []);
    assertEquals(listed.hits(), 0);
    assertEquals(existsSync(join(setup.state, "check-relays")), false);
    assertEquals(readdirSync(setup.cache.directory).sort(), [
      "corepack",
      "deno",
      "npm",
      "pnpm-store",
      "xdg",
    ]);
  } finally {
    listed.server.close();
    cleanup(setup);
  }
});

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  });
  assertEquals(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function runLaunch(
  launch: { executable: string; args: readonly string[] },
  cwd: string,
  environment: Record<string, string>,
): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(launch.executable, [...launch.args], {
      cwd,
      env: { PATH: process.env.PATH ?? "/usr/bin", ...environment },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => out += chunk);
    child.stderr.on("data", (chunk) => err += chunk);
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

test("a check that rewrites the worktree's git pointer cannot reach the state folder in a later check", async () => {
  const setup = await fixture();
  try {
    git(setup.repository, ["init", "--quiet", "--initial-branch=main"]);
    writeFileSync(join(setup.repository, "file"), "x");
    git(setup.repository, ["add", "file"]);
    git(setup.repository, [
      "-c",
      "user.name=probe",
      "-c",
      "user.email=probe@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "seed",
    ]);
    rmSync(setup.worktree, { recursive: true, force: true });
    git(setup.repository, [
      "worktree",
      "add",
      "--quiet",
      "--detach",
      setup.worktree,
    ]);
    const administration = git(setup.worktree, [
      "rev-parse",
      "--absolute-git-dir",
    ]);
    const network = createCheckNetwork({
      stateDir: setup.state,
      gateway: false,
    });
    const session = await network.open({
      hosts: [],
      attemptRoot: setup.attemptRoot,
      worktree: setup.worktree,
      cacheDirectory: setup.cache.directory,
      repository: setup.repository,
      administration,
    });
    const environment = {
      HOME: join(setup.attemptRoot, "home"),
      TMPDIR: join(setup.attemptRoot, "tmp"),
      STATE: setup.state,
    };
    const rewrite = await runLaunch(
      session.launch(
        ["/bin/sh", "-c", 'printf "gitdir: %s\\n" "$STATE" > .git'],
        environment,
      ),
      setup.worktree,
      environment,
    );
    assertEquals(rewrite.code, 0, rewrite.err);
    assertEquals(
      readFileSync(join(setup.worktree, ".git"), "utf8").trim(),
      `gitdir: ${setup.state}`,
    );
    const later = await runLaunch(
      session.launch(
        [
          "/bin/sh",
          "-c",
          'ls "$STATE"; echo plant > "$STATE/planted" 2>/dev/null; echo done',
        ],
        environment,
      ),
      setup.worktree,
      environment,
    );
    await session.close();
    assertEquals(later.code, 0, later.err);
    assertEquals(later.out.trim().split("\n").slice(0, 2), [
      "check-caches",
      "checks",
    ]);
    assertEquals(existsSync(join(setup.state, "planted")), false);
    assertEquals(existsSync(join(setup.state, "registration.json")), true);
  } finally {
    cleanup(setup);
  }
});
