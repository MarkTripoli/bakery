import { test } from "node:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { connect, type Socket } from "node:net";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  CHECK_CACHE_DIRECTORY,
  CHECK_RELAY_DIRECTORY,
  checkCacheEnvironment,
  checkLaunch,
  CheckNetworkUnavailableError,
  createCheckNetwork,
  gatewayConfigured,
  prepareCheckCache,
  takeGatewayNonce,
} from "../../apps/worker/src/check-network.ts";
import { checkEgressList } from "../../apps/worker/src/check-hosts.ts";
import { EGRESS_GATEWAY_KEY } from "../../apps/worker/src/egress-gateway.ts";
import {
  formatRouteMap,
  parseEgressList,
  planEgress,
} from "../../apps/worker/src/egress.ts";

const REPOSITORY = "0b6f2c1e-7a3d-4c5b-8e9f-1a2b3c4d5e6f";
const OTHER_REPOSITORY = "9c8d7e6f-5a4b-4c3d-8e2f-0a1b2c3d4e5f";

function temporary(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const baseInput = {
  egressLauncher: "/boundary/egress.sh",
  launcher: "/boundary/launch.sh",
  node: "/node",
  relayScript: "/worker/egress-relay.ts",
  hidden: ["/state"],
  readable: [],
  writable: ["/state/checks/a", "/state/check-caches/r"],
  cwd: "/state/checks/a/worktree",
  environmentNames: ["PATH", "HOME", "PATH", "npm_config_cache"],
  argv: ["pnpm", "install"],
};

function flagValues(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, index) => arg === flag ? [args[index + 1]!] : []);
}

test("a check with no hosts runs in a namespace with no network and no relay", () => {
  const launch = checkLaunch({ ...baseInput, hosts: [] });
  assertEquals(launch.executable, "/boundary/launch.sh");
  assert(launch.args.includes("--no-net"));
  for (const flag of ["--node", "--script", "--allow", "--relay-socket"]) {
    assertEquals(launch.args.includes(flag), false, flag);
  }
  assertEquals(launch.args.slice(-5), [
    "--",
    "/usr/bin/env",
    "--",
    "pnpm",
    "install",
  ]);
});

test("a check names its tool by PATH and keeps an absolute tool as it is", () => {
  const bare = checkLaunch({ ...baseInput, hosts: [] });
  const absolute = checkLaunch({
    ...baseInput,
    hosts: [],
    argv: ["/bin/sh", "-c", "true"],
  });
  assertEquals(absolute.args.slice(-4), ["--", "/bin/sh", "-c", "true"]);
  assertEquals(bare.args.slice(-5), [
    "--",
    "/usr/bin/env",
    "--",
    "pnpm",
    "install",
  ]);
});

test("the real launcher accepts the arguments a check builds for a bare tool name", () => {
  const directory = temporary("check-launch-");
  try {
    const recorded = join(directory, "recorded");
    const fakeBwrap = join(directory, "bwrap");
    writeFileSync(
      fakeBwrap,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${recorded}\n`,
      { mode: 0o755 },
    );
    const launch = checkLaunch({
      ...baseInput,
      launcher: fileURLToPath(
        new URL("../../infra/exec-boundary/launch.sh", import.meta.url),
      ),
      bwrap: fakeBwrap,
      hosts: [],
      hidden: [directory],
      writable: [directory],
      cwd: directory,
    });
    execFileSync(launch.executable, launch.args, { stdio: "pipe" });
    const forwarded = readFileSync(recorded, "utf8").trim().split("\n");
    assertEquals(forwarded.slice(-5), [
      "--",
      "/usr/bin/env",
      "--",
      "pnpm",
      "install",
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a check with hosts runs behind the egress launcher with exactly those hosts on 443", () => {
  const launch = checkLaunch({
    ...baseInput,
    hosts: ["registry.npmjs.org", "deno.land"],
    relaySocket: "/state/check-relays/r-1/s",
    bwrap: "/usr/lib/bakery-worker/bwrap",
  });
  assertEquals(launch.executable, "/boundary/egress.sh");
  assertEquals(flagValues(launch.args, "--allow"), [
    "registry.npmjs.org:443,deno.land:443",
  ]);
  assertEquals(flagValues(launch.args, "--relay-socket"), [
    "/state/check-relays/r-1/s",
  ]);
  assertEquals(flagValues(launch.args, "--bwrap"), [
    "/usr/lib/bakery-worker/bwrap",
    "/usr/lib/bakery-worker/bwrap",
  ]);
  assertEquals(launch.args.includes("--no-net"), false);
  assertEquals(launch.args.join(" ").includes(EGRESS_GATEWAY_KEY), false);
  assertEquals(launch.args.slice(-5), [
    "--",
    "/usr/bin/env",
    "--",
    "pnpm",
    "install",
  ]);
});

test("the sandbox hides the state folder, then binds only the attempt, the cache and the worktree admin back", () => {
  const launch = checkLaunch({ ...baseInput, hosts: [] });
  assertEquals(flagValues(launch.args, "--hide"), ["/state"]);
  assertEquals(flagValues(launch.args, "--rw"), [
    "/state/checks/a",
    "/state/check-caches/r",
  ]);
  assert(launch.args.indexOf("--hide") < launch.args.indexOf("--rw"));
  assertEquals(flagValues(launch.args, "--cwd"), ["/state/checks/a/worktree"]);
  assertEquals(flagValues(launch.args, "--env"), [
    "PATH",
    "HOME",
    "npm_config_cache",
  ]);
  assert(launch.args.includes("--ro-root"));
});

test("a check's egress plan gives each host its own loopback address and no other route", () => {
  const plan = planEgress(
    parseEgressList(checkEgressList(["registry.npmjs.org", "deno.land"])),
  );
  assertEquals(
    plan.routes.map((route) => [route.host, route.port]),
    [["registry.npmjs.org", 443], ["deno.land", 443]],
  );
  assertEquals(new Set(plan.routes.map((route) => route.address)).size, 2);
  const text = formatRouteMap(plan);
  assertEquals(text.includes("127.77.255.254"), false);
  assertEquals(plan.hostsFile.includes("registry.npmjs.org"), true);
});

test("cache variables point into the repository cache and carry no home or credential path", () => {
  const environment = checkCacheEnvironment("/state/check-caches/r");
  assertEquals(Object.keys(environment).sort(), [
    "COREPACK_HOME",
    "DENO_DIR",
    "XDG_CACHE_HOME",
    "npm_config_cache",
    "npm_config_store_dir",
  ]);
  for (const value of Object.values(environment)) {
    assert(value.startsWith("/state/check-caches/r/"), value);
  }
  assertEquals(new Set(Object.values(environment)).size, 5);
});

const BASE_SHA = "a".repeat(40);
const REVISION_ONE = "b".repeat(40);
const REVISION_TWO = "c".repeat(40);
const REVISION_THREE = "d".repeat(40);

function scope(repositoryId: string, revision: string) {
  return { repositoryId, revision, baseSha: BASE_SHA };
}

test("a base cache is private, created on demand and separate from every other repository's", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const first = await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA));
    const again = await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA));
    const other = await prepareCheckCache(
      state,
      scope(OTHER_REPOSITORY, BASE_SHA),
    );
    assertEquals(first.trust, "base");
    assertEquals(
      first.directory,
      join(state, CHECK_CACHE_DIRECTORY, REPOSITORY, "base"),
    );
    assertEquals(again.directory, first.directory);
    assert(other.directory !== first.directory);
    for (
      const path of [
        join(state, CHECK_CACHE_DIRECTORY),
        join(state, CHECK_CACHE_DIRECTORY, REPOSITORY),
        first.directory,
        ...Object.values(first.environment),
      ]
    ) {
      assertEquals(statSync(path).mode & 0o777, 0o700, path);
    }
    for (const value of Object.values(other.environment)) {
      assertEquals(value.startsWith(first.directory), false);
    }
    assertEquals(readdirSync(first.directory).sort(), [
      "corepack",
      "deno",
      "npm",
      "pnpm-store",
      "xdg",
    ]);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("a candidate revision gets its own cache that the base cache and other revisions never see", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const base = await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA));
    const one = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_ONE),
    );
    const two = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_TWO),
    );
    const oneAgain = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_ONE),
    );
    assertEquals(one.trust, "revision");
    assertEquals(
      one.directory,
      join(state, CHECK_CACHE_DIRECTORY, REPOSITORY, "revisions", REVISION_ONE),
    );
    assertEquals(oneAgain.directory, one.directory);
    for (const [first, second] of [[base, one], [one, two], [base, two]]) {
      assertEquals(first!.directory.startsWith(second!.directory), false);
      assertEquals(second!.directory.startsWith(first!.directory), false);
      const names = new Set(Object.values(first!.environment));
      for (const value of Object.values(second!.environment)) {
        assertEquals(names.has(value), false);
      }
    }
    writeFileSync(join(one.environment.npm_config_cache!, "poison"), "x");
    assertEquals(readdirSync(base.environment.npm_config_cache!), []);
    assertEquals(readdirSync(two.environment.npm_config_cache!), []);
    assert(existsSync(join(oneAgain.environment.npm_config_cache!, "poison")));
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("only the newest candidate caches are kept and the base cache is never pruned", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const limits = { maxRevisions: 2 };
    const base = await prepareCheckCache(
      state,
      scope(REPOSITORY, BASE_SHA),
      limits,
    );
    const one = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_ONE),
      limits,
    );
    utimesSync(one.directory, new Date(1_000), new Date(1_000));
    const two = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_TWO),
      limits,
    );
    utimesSync(two.directory, new Date(2_000), new Date(2_000));
    const three = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_THREE),
      limits,
    );
    assertEquals(existsSync(one.directory), false);
    assert(existsSync(two.directory));
    assert(existsSync(three.directory));
    assert(existsSync(base.directory));
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("a candidate cache used within the last hours is never pruned by another attempt", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const limits = { maxRevisions: 2 };
    const base = await prepareCheckCache(
      state,
      scope(REPOSITORY, BASE_SHA),
      limits,
    );
    const one = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_ONE),
      limits,
    );
    const two = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_TWO),
      limits,
    );
    utimesSync(one.directory, new Date(Date.now() - 60_000), new Date());
    const three = await prepareCheckCache(
      state,
      scope(REPOSITORY, REVISION_THREE),
      limits,
    );
    assert(existsSync(one.directory));
    assert(existsSync(two.directory));
    assert(existsSync(three.directory));
    assert(existsSync(base.directory));
    const aged = new Date(Date.now() - 7 * 60 * 60 * 1000);
    utimesSync(one.directory, aged, aged);
    utimesSync(two.directory, aged, aged);
    await prepareCheckCache(state, scope(REPOSITORY, REVISION_THREE), limits);
    assertEquals(
      [existsSync(one.directory), existsSync(two.directory)].filter(Boolean)
        .length,
      1,
    );
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("the gateway secret is read once and removed from the environment", () => {
  const name = "BAKERY_WORKER_GATEWAY_NONCE";
  const secret = "s".repeat(43);
  process.env[name] = secret;
  const environment: Record<string, string | undefined> = { [name]: secret };
  try {
    assertEquals(takeGatewayNonce(environment), secret);
    assertEquals(name in environment, false);
    assertEquals(takeGatewayNonce(environment), undefined);
    assertEquals(takeGatewayNonce(), secret);
    assertEquals(process.env[name], undefined);
  } finally {
    delete process.env[name];
  }
});

test("a cache keeps what it holds and is emptied only when it passes its size or entry limit", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const cache = await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA));
    const kept = join(cache.environment.npm_config_cache!, "package");
    writeFileSync(kept, "x".repeat(100));
    await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA), {
      maxBytes: 100,
    });
    assert(existsSync(kept));
    await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA), {
      maxBytes: 99,
    });
    assertEquals(existsSync(kept), false);
    assert(existsSync(cache.environment.npm_config_cache!));
    writeFileSync(kept, "x");
    await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA), {
      maxEntries: 6,
    });
    assert(existsSync(kept));
    await prepareCheckCache(state, scope(REPOSITORY, BASE_SHA), {
      maxEntries: 5,
    });
    assertEquals(existsSync(kept), false);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("a cache scope that is not a repository id and commit shas is refused", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    for (
      const bad of [
        scope("../escape", BASE_SHA),
        scope("", BASE_SHA),
        scope("a/b", BASE_SHA),
        scope("0b6f2c1e", BASE_SHA),
        scope(REPOSITORY.toUpperCase(), BASE_SHA),
        scope(REPOSITORY, "../../escape"),
        scope(REPOSITORY, "B".repeat(40)),
        { repositoryId: REPOSITORY, revision: BASE_SHA, baseSha: "short" },
      ]
    ) {
      let refusal: unknown;
      try {
        await prepareCheckCache(state, bad);
      } catch (error) {
        refusal = error;
      }
      assert(refusal instanceof CheckNetworkUnavailableError, bad.repositoryId);
    }
    assertEquals(existsSync(join(state, "escape")), false);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("the gateway counts as configured only when the net allowlist names it", () => {
  assertEquals(gatewayConfigured(undefined), false);
  assertEquals(gatewayConfigured("bakery.example.test:443"), false);
  assertEquals(
    gatewayConfigured(`bakery.example.test:443,${EGRESS_GATEWAY_KEY}`),
    true,
  );
});

type Session = {
  state: string;
  repository: string;
  request: Parameters<ReturnType<typeof createCheckNetwork>["open"]>[0];
};

function sessionFixture(hosts: readonly string[]): Session {
  const state = realTemporary("bakery-check-network-");
  const attemptRoot = join(state, "checks", "attempt");
  const worktree = join(attemptRoot, "worktree");
  const cacheDirectory = join(state, CHECK_CACHE_DIRECTORY, REPOSITORY);
  const repository = realTemporary("bakery-check-repository-");
  for (const path of [worktree, cacheDirectory]) {
    mkdirSync(path, { recursive: true });
  }
  return {
    state,
    repository,
    request: { hosts, attemptRoot, worktree, cacheDirectory, repository },
  };
}

function realTemporary(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

const stubLaunchers = {
  launcher: "/usr/bin/true",
  egressLauncher: "/usr/bin/true",
};

test("a check network refuses to start a relay when the gateway turned the worker down", async () => {
  const fixture = sessionFixture(["reach.example.test"]);
  try {
    const network = createCheckNetwork({
      stateDir: fixture.state,
      gateway: true,
      register: () => Promise.resolve(false),
      ...stubLaunchers,
    });
    let refusal: unknown;
    try {
      await network.open(fixture.request);
    } catch (error) {
      refusal = error;
    }
    assert(refusal instanceof CheckNetworkUnavailableError);
    assertEquals(existsSync(join(fixture.state, CHECK_RELAY_DIRECTORY)), false);
  } finally {
    rmSync(fixture.state, { recursive: true, force: true });
    rmSync(fixture.repository, { recursive: true, force: true });
  }
});

test("a check network with no hosts starts no relay and runs without a network", async () => {
  const fixture = sessionFixture([]);
  try {
    const network = createCheckNetwork({
      stateDir: fixture.state,
      gateway: true,
      register: () => Promise.resolve(true),
      ...stubLaunchers,
    });
    const session = await network.open(fixture.request);
    const launch = session.launch(["/bin/true"], { HOME: "/h" });
    assert(launch.args.includes("--no-net"));
    await session.close();
    assertEquals(existsSync(join(fixture.state, CHECK_RELAY_DIRECTORY)), false);
  } finally {
    rmSync(fixture.state, { recursive: true, force: true });
    rmSync(fixture.repository, { recursive: true, force: true });
  }
});

function request(socketPath: string, line: string): Promise<string> {
  return new Promise((resolve) => {
    const socket: Socket = connect(socketPath);
    let reply = "";
    socket.on("connect", () => socket.write(line));
    socket.on("data", (chunk) => reply += chunk);
    socket.on("close", () => resolve(reply));
    socket.on("error", () => socket.destroy());
    setTimeout(() => {
      socket.destroy();
      resolve(reply);
    }, 300);
  });
}

test("a check's relay dials only a listed host and is gone when the session closes", async () => {
  const fixture = sessionFixture(["reach.example.test"]);
  const dialed: string[] = [];
  try {
    const network = createCheckNetwork({
      stateDir: fixture.state,
      gateway: false,
      dial: (_token, host, port) => {
        dialed.push(`${host}:${port}`);
        return Promise.reject(new Error("refused"));
      },
      ...stubLaunchers,
    });
    const session = await network.open(fixture.request);
    const launch = session.launch(["/bin/true"], { HOME: "/h" });
    const [socketPath] = flagValues(launch.args, "--relay-socket");
    assert(socketPath !== undefined && existsSync(socketPath));
    assertEquals(statSync(join(socketPath, "..")).mode & 0o777, 0o700);
    await request(socketPath, "other.example.test:443\n");
    await request(socketPath, "reach.example.test:80\n");
    await request(socketPath, "127.0.0.1:443\n");
    assertEquals(dialed, []);
    await request(socketPath, "reach.example.test:443\n");
    assertEquals(dialed, ["reach.example.test:443"]);
    await session.close();
    assertEquals(existsSync(socketPath), false);
    assertEquals(
      flagValues(launch.args, "--rw").includes(fixture.state),
      false,
    );
    assertEquals(flagValues(launch.args, "--hide"), [fixture.state]);
    await network.sweep();
    assertEquals(existsSync(join(fixture.state, CHECK_RELAY_DIRECTORY)), false);
  } finally {
    rmSync(fixture.state, { recursive: true, force: true });
    rmSync(fixture.repository, { recursive: true, force: true });
  }
});

test("a check network without its launcher refuses and starts nothing", async () => {
  const fixture = sessionFixture(["reach.example.test"]);
  try {
    const network = createCheckNetwork({
      stateDir: fixture.state,
      gateway: false,
      launcher: "/usr/bin/true",
      egressLauncher: join(fixture.state, "missing.sh"),
    });
    let refusal: unknown;
    try {
      await network.open(fixture.request);
    } catch (error) {
      refusal = error;
    }
    assert(refusal instanceof CheckNetworkUnavailableError);
    assertEquals(existsSync(join(fixture.state, CHECK_RELAY_DIRECTORY)), false);
  } finally {
    rmSync(fixture.state, { recursive: true, force: true });
    rmSync(fixture.repository, { recursive: true, force: true });
  }
});

type AdministrationFixture = {
  state: string;
  repository: string;
  administration: string;
  request: Session["request"];
};

function administrationFixture(): AdministrationFixture {
  const fixture = sessionFixture([]);
  const administration = join(fixture.repository, ".git", "worktrees", "w1");
  mkdirSync(administration, { recursive: true });
  writeFileSync(
    join(fixture.request.worktree, ".git"),
    `gitdir: ${administration}\n`,
  );
  return {
    state: fixture.state,
    repository: fixture.repository,
    administration,
    request: { ...fixture.request, administration },
  };
}

async function openWith(
  fixture: AdministrationFixture,
  request: Session["request"],
) {
  const network = createCheckNetwork({
    stateDir: fixture.state,
    gateway: false,
    ...stubLaunchers,
  });
  return await network.open(request);
}

function cleanUp(fixture: { state: string; repository: string }): void {
  rmSync(fixture.state, { recursive: true, force: true });
  rmSync(fixture.repository, { recursive: true, force: true });
}

test("the worktree's git folder, found before any check ran, is the only extra writable folder", async () => {
  const fixture = administrationFixture();
  try {
    const session = await openWith(fixture, fixture.request);
    const writable = flagValues(
      session.launch(["/bin/true"], {}).args,
      "--rw",
    );
    assert(writable.includes(realpathSync(fixture.administration)));
    assertEquals(writable, [
      realpathSync(fixture.request.attemptRoot),
      realpathSync(fixture.request.cacheDirectory),
      realpathSync(fixture.administration),
    ]);
  } finally {
    cleanUp(fixture);
  }
});

test("a check that rewrites the worktree's .git file cannot move the writable folder", async () => {
  const fixture = administrationFixture();
  try {
    writeFileSync(
      join(fixture.request.worktree, ".git"),
      `gitdir: ${fixture.state}\n`,
    );
    const session = await openWith(fixture, fixture.request);
    const args = session.launch(["/bin/true"], {}).args;
    const writable = flagValues(args, "--rw");
    assertEquals(writable.includes(realpathSync(fixture.state)), false);
    assert(writable.includes(realpathSync(fixture.administration)));
    assertEquals(flagValues(args, "--hide"), [realpathSync(fixture.state)]);
  } finally {
    cleanUp(fixture);
  }
});

test("a git folder outside the repository's worktrees folder is refused", async () => {
  const fixture = administrationFixture();
  const escape = join(fixture.repository, ".git", "worktrees", "escape");
  symlinkSync(fixture.state, escape);
  try {
    for (
      const administration of [
        fixture.state,
        fixture.repository,
        join(fixture.repository, ".git"),
        escape,
        join(fixture.state, "missing"),
      ]
    ) {
      let refusal: unknown;
      try {
        await openWith(fixture, { ...fixture.request, administration });
      } catch (error) {
        refusal = error;
      }
      assert(refusal instanceof CheckNetworkUnavailableError, administration);
    }
  } finally {
    cleanUp(fixture);
  }
});

test("a worktree with no known git folder gets no extra writable folder", async () => {
  const fixture = administrationFixture();
  try {
    const session = await openWith(fixture, {
      ...fixture.request,
      administration: undefined,
    });
    assertEquals(
      flagValues(session.launch(["/bin/true"], {}).args, "--rw").length,
      2,
    );
  } finally {
    cleanUp(fixture);
  }
});
