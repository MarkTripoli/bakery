import { test } from "node:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  assertEquals(launch.args.slice(-3), ["--", "pnpm", "install"]);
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
  assertEquals(launch.args.slice(-3), ["--", "pnpm", "install"]);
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

test("a repository's cache is private, created on demand and separate from every other repository's", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const first = await prepareCheckCache(state, REPOSITORY);
    const again = await prepareCheckCache(state, REPOSITORY);
    const other = await prepareCheckCache(state, OTHER_REPOSITORY);
    assertEquals(
      first.directory,
      join(state, CHECK_CACHE_DIRECTORY, REPOSITORY),
    );
    assertEquals(again.directory, first.directory);
    assert(other.directory !== first.directory);
    for (
      const path of [
        join(state, CHECK_CACHE_DIRECTORY),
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

test("a cache keeps what it holds and is emptied only when it passes its size limit", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    const cache = await prepareCheckCache(state, REPOSITORY);
    const kept = join(cache.environment.npm_config_cache!, "package");
    writeFileSync(kept, "x".repeat(100));
    await prepareCheckCache(state, REPOSITORY, 100);
    assert(existsSync(kept));
    await prepareCheckCache(state, REPOSITORY, 99);
    assertEquals(existsSync(kept), false);
    assert(existsSync(cache.environment.npm_config_cache!));
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test("a cache name that is not a repository id is refused", async () => {
  const state = temporary("bakery-check-cache-");
  try {
    for (
      const bad of [
        "../escape",
        "",
        "a/b",
        "0b6f2c1e",
        REPOSITORY.toUpperCase(),
      ]
    ) {
      let refusal: unknown;
      try {
        await prepareCheckCache(state, bad);
      } catch (error) {
        refusal = error;
      }
      assert(refusal instanceof CheckNetworkUnavailableError, bad);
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
