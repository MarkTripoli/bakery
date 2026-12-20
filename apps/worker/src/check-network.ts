import type { Server, Socket } from "node:net";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  stat,
  utimes,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHECK_HOST_PORT, checkEgressList } from "./check-hosts.ts";
import {
  dialPublicHost,
  dialThroughGateway,
  EGRESS_GATEWAY_KEY,
  newGatewayToken,
  registerWithGateway,
} from "./egress-gateway.ts";
import {
  closeOuterRelay,
  type EgressEndpoint,
  serveOuterRelay,
} from "./egress.ts";

export const CHECK_CACHE_DIRECTORY = "check-caches";
export const CHECK_RELAY_DIRECTORY = "check-relays";
export const CHECK_CACHE_MAX_BYTES = 8 * 1024 * 1024 * 1024;
export const CHECK_CACHE_MAX_ENTRIES = 2_000_000;
export const CHECK_CACHE_MAX_REVISIONS = 4;
export const CHECK_CACHE_MIN_REVISION_AGE_MS = 6 * 60 * 60 * 1000;
export const GATEWAY_NONCE_ENVIRONMENT_NAME = "BAKERY_WORKER_GATEWAY_NONCE";
export const CHECK_RELAY_IDLE_MS = 60_000;

export function takeGatewayNonce(
  environment: Record<string, string | undefined> = process.env,
): string | undefined {
  const nonce = environment[GATEWAY_NONCE_ENVIRONMENT_NAME];
  delete environment[GATEWAY_NONCE_ENVIRONMENT_NAME];
  return nonce === undefined || nonce === "" ? undefined : nonce;
}

const REPOSITORY_KEY = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const REVISION_KEY = /^[0-9a-f]{40}$/;
const BASE_CACHE = "base";
const REVISION_CACHES = "revisions";
const CACHE_PARTS = Object.freeze({
  npm: "npm",
  xdg: "xdg",
  deno: "deno",
  pnpmStore: "pnpm-store",
  corepack: "corepack",
});
const BOUNDARY_DIRECTORY = fileURLToPath(
  new URL("../../../infra/exec-boundary/", import.meta.url),
);
const EGRESS_LAUNCHER = join(BOUNDARY_DIRECTORY, "egress.sh");
const LAUNCHER = join(BOUNDARY_DIRECTORY, "launch.sh");
const RELAY_SCRIPT = fileURLToPath(
  new URL("../scripts/egress-relay.ts", import.meta.url),
);
const PRIVATE_DIRECTORY_MODE = 0o700;
const PATH_LOOKUP = "/usr/bin/env";
const INHERITED_ENVIRONMENT_NAMES = Object.freeze([
  "PATH",
  "DENO_DIR",
  "TMPDIR",
]);

export class CheckNetworkUnavailableError extends Error {
  constructor(reason: string) {
    super(`CHECK_NETWORK_UNAVAILABLE: ${reason}`);
  }
}

export type CheckCache = Readonly<{
  directory: string;
  trust: "base" | "revision";
  environment: Readonly<Record<string, string>>;
}>;

export type CheckCacheScope = Readonly<{
  repositoryId: string;
  revision: string;
  baseSha: string;
}>;

export type CheckCacheLimits = Readonly<{
  maxBytes?: number;
  maxEntries?: number;
  maxRevisions?: number;
  minRevisionAgeMs?: number;
}>;

async function treeExceeds(
  path: string,
  maxBytes: number,
  maxEntries: number,
): Promise<boolean> {
  let bytes = 0;
  let entries = 0;
  const pending = [path];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      entries += 1;
      if (entries > maxEntries) return true;
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(entryPath);
      else if (entry.isFile()) {
        bytes += (await lstat(entryPath)).size;
        if (bytes > maxBytes) return true;
      }
    }
  }
  return false;
}

export function checkCacheEnvironment(
  directory: string,
): Readonly<Record<string, string>> {
  return Object.freeze({
    npm_config_cache: join(directory, CACHE_PARTS.npm),
    XDG_CACHE_HOME: join(directory, CACHE_PARTS.xdg),
    DENO_DIR: join(directory, CACHE_PARTS.deno),
    pnpm_config_store_dir: join(directory, CACHE_PARTS.pnpmStore),
    COREPACK_HOME: join(directory, CACHE_PARTS.corepack),
  });
}

async function createPrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  await chmod(path, PRIVATE_DIRECTORY_MODE);
}

async function createCacheDirectories(directory: string): Promise<void> {
  await createPrivateDirectory(directory);
  for (const part of Object.values(CACHE_PARTS)) {
    await createPrivateDirectory(join(directory, part));
  }
}

async function pruneRevisionCaches(
  revisionsDirectory: string,
  keep: string,
  maxRevisions: number,
  minAgeMs: number,
  now: number,
): Promise<void> {
  const names = await readdir(revisionsDirectory);
  const others = await Promise.all(
    names.filter((name) => name !== keep).map(async (name) => ({
      name,
      modified: (await lstat(join(revisionsDirectory, name))).mtimeMs,
    })),
  );
  others.sort((first, second) => second.modified - first.modified);
  for (const stale of others.slice(Math.max(0, maxRevisions - 1))) {
    if (now - stale.modified < minAgeMs) continue;
    await rm(join(revisionsDirectory, stale.name), {
      recursive: true,
      force: true,
    });
  }
}

export async function prepareCheckCache(
  stateDir: string,
  scope: CheckCacheScope,
  limits: CheckCacheLimits = {},
): Promise<CheckCache> {
  if (!REPOSITORY_KEY.test(scope.repositoryId)) {
    throw new CheckNetworkUnavailableError("the repository id is not a uuid");
  }
  if (!REVISION_KEY.test(scope.revision) || !REVISION_KEY.test(scope.baseSha)) {
    throw new CheckNetworkUnavailableError("the revision is not a commit sha");
  }
  const maxBytes = limits.maxBytes ?? CHECK_CACHE_MAX_BYTES;
  const maxEntries = limits.maxEntries ?? CHECK_CACHE_MAX_ENTRIES;
  const maxRevisions = limits.maxRevisions ?? CHECK_CACHE_MAX_REVISIONS;
  const trust = scope.revision === scope.baseSha ? "base" : "revision";
  const repositoryDirectory = join(
    stateDir,
    CHECK_CACHE_DIRECTORY,
    scope.repositoryId,
  );
  await createPrivateDirectory(join(stateDir, CHECK_CACHE_DIRECTORY));
  await createPrivateDirectory(repositoryDirectory);
  const revisionsDirectory = join(repositoryDirectory, REVISION_CACHES);
  const directory = trust === "base"
    ? join(repositoryDirectory, BASE_CACHE)
    : join(revisionsDirectory, scope.revision);
  if (trust === "revision") {
    await createPrivateDirectory(revisionsDirectory);
  }
  await createCacheDirectories(directory);
  if (await treeExceeds(directory, maxBytes, maxEntries)) {
    await rm(directory, { recursive: true, force: true });
    await createCacheDirectories(directory);
  }
  if (trust === "revision") {
    const now = new Date();
    await utimes(directory, now, now);
    await pruneRevisionCaches(
      revisionsDirectory,
      scope.revision,
      maxRevisions,
      limits.minRevisionAgeMs ?? CHECK_CACHE_MIN_REVISION_AGE_MS,
      now.getTime(),
    );
  }
  return { directory, trust, environment: checkCacheEnvironment(directory) };
}

export type CheckLauncherInput = Readonly<{
  egressLauncher: string;
  launcher: string;
  node: string;
  relayScript: string;
  bwrap?: string;
  hosts: readonly string[];
  relaySocket?: string;
  loopbackPorts?: readonly number[];
  hidden: readonly string[];
  readable: readonly string[];
  writable: readonly string[];
  cwd: string;
  environmentNames: readonly string[];
  argv: readonly string[];
}>;

export type CheckLaunch = Readonly<{
  executable: string;
  args: readonly string[];
}>;

function absoluteArgv(argv: readonly string[]): readonly string[] {
  return argv[0]?.startsWith("/") ? argv : [PATH_LOOKUP, "--", ...argv];
}

export function checkLaunch(input: CheckLauncherInput): CheckLaunch {
  const argv = absoluteArgv(input.argv);
  const bwrap = input.bwrap === undefined ? [] : ["--bwrap", input.bwrap];
  const sandbox = [
    "--ro-root",
    "--proc",
    ...input.hidden.flatMap((path) => ["--hide", path]),
    ...input.readable.flatMap((path) => ["--ro", path]),
    ...input.writable.flatMap((path) => ["--rw", path]),
    "--cwd",
    input.cwd,
    ...[...new Set(input.environmentNames)].flatMap((
      name,
    ) => ["--env", name]),
  ];
  const allow = input.loopbackPorts === undefined
    ? checkEgressList(input.hosts)
    : input.loopbackPorts.map((port) => `127.0.0.1:${port}`).join(",");
  const relaySocket = input.loopbackPorts === undefined
    ? input.relaySocket
    : undefined;
  if (allow === "") {
    return {
      executable: input.launcher,
      args: [...bwrap, ...sandbox, "--no-net", "--", ...argv],
    };
  }
  return {
    executable: input.egressLauncher,
    args: [
      ...bwrap,
      "--node",
      input.node,
      "--script",
      input.relayScript,
      "--allow",
      allow,
      ...(relaySocket === undefined ? [] : ["--relay-socket", relaySocket]),
      "--",
      ...bwrap,
      ...sandbox,
      "--",
      ...argv,
    ],
  };
}

export type CheckNetworkSession = Readonly<{
  launch: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
  ) => CheckLaunch;
  launchLoopback?: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
    loopbackPorts: readonly number[],
  ) => CheckLaunch;
  close: () => Promise<void>;
}>;

export type CheckSessionRequest = Readonly<{
  hosts: readonly string[];
  attemptRoot: string;
  worktree: string;
  cacheDirectory: string;
  repository: string;
}>;

export type CheckNetwork = Readonly<{
  open: (request: CheckSessionRequest) => Promise<CheckNetworkSession>;
  sweep: () => Promise<void>;
}>;

export type CheckNetworkOptions = Readonly<{
  stateDir: string;
  gateway: boolean;
  bwrap?: string;
  node?: string;
  egressLauncher?: string;
  launcher?: string;
  relayScript?: string;
  gatewayNonce?: string;
  register?: (token: string, nonce: string | undefined) => Promise<boolean>;
  dial?: (token: string, host: string, port: number) => Promise<Socket>;
}>;

export function gatewayConfigured(netAllow: string | undefined): boolean {
  return (netAllow ?? "").split(",").some((entry) =>
    entry.trim() === EGRESS_GATEWAY_KEY
  );
}

export function dockerSocketPaths(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  const paths = ["/run/docker.sock", "/var/run/docker.sock"];
  const host = environment.DOCKER_HOST ?? "";
  if (host.startsWith("unix:///")) paths.push(host.slice("unix://".length));
  const runtime = environment.XDG_RUNTIME_DIR ?? "";
  if (runtime.startsWith("/")) paths.push(join(runtime, "docker.sock"));
  return [...new Set(paths)];
}

function inside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

async function listening(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (server.listening) {
      resolve();
      return;
    }
    server.once("error", reject);
    server.once("listening", () => resolve());
  });
}

export function createCheckNetwork(options: CheckNetworkOptions): CheckNetwork {
  const token = newGatewayToken();
  const registered = options.gateway
    ? (options.register ?? registerWithGateway)(token, options.gatewayNonce)
    : Promise.resolve(true);
  const dial = options.dial ??
    (options.gateway
      ? dialThroughGateway
      : (_token: string, host: string, port: number) =>
        dialPublicHost(host, port));
  const egressLauncher = options.egressLauncher ?? EGRESS_LAUNCHER;
  const launcher = options.launcher ?? LAUNCHER;
  const relayScript = options.relayScript ?? RELAY_SCRIPT;
  const node = options.node ?? process.execPath;
  const relayBase = join(options.stateDir, CHECK_RELAY_DIRECTORY);

  const startRelay = async (hosts: readonly string[]) => {
    if (hosts.length === 0) return undefined;
    if (!await registered) {
      throw new CheckNetworkUnavailableError("the egress gateway refused");
    }
    await createPrivateDirectory(relayBase);
    const directory = await mkdtemp(join(relayBase, "r-"));
    const socketPath = join(directory, "s");
    const endpoints: EgressEndpoint[] = hosts.map((host) => ({
      host,
      port: CHECK_HOST_PORT,
    }));
    const server = serveOuterRelay(socketPath, endpoints, {
      dial: (endpoint) => dial(token, endpoint.host, endpoint.port),
      idleMs: CHECK_RELAY_IDLE_MS,
    });
    try {
      await listening(server);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    return { server, directory, socketPath };
  };

  return {
    async open(request) {
      for (
        const script of [
          launcher,
          ...(request.hosts.length > 0 ? [egressLauncher] : []),
        ]
      ) {
        const found = await stat(script).catch(() => undefined);
        if (found === undefined || (found.mode & 0o100) === 0) {
          throw new CheckNetworkUnavailableError(
            "a boundary launcher is missing",
          );
        }
      }
      const stateReal = await realpath(options.stateDir);
      const repositoryReal = await realpath(request.repository);
      const relay = await startRelay(request.hosts);
      const readable = inside(stateReal, repositoryReal)
        ? [repositoryReal]
        : [];
      const writable = [
        await realpath(request.attemptRoot),
        await realpath(request.cacheDirectory),
      ];
      return {
        launchLoopback(argv, environment, loopbackPorts) {
          return checkLaunch({
            egressLauncher,
            launcher,
            node,
            relayScript,
            bwrap: options.bwrap,
            hosts: [],
            loopbackPorts,
            hidden: [stateReal, ...dockerSocketPaths()],
            readable,
            writable,
            cwd: request.worktree,
            environmentNames: [
              ...INHERITED_ENVIRONMENT_NAMES,
              ...Object.keys(environment),
            ],
            argv,
          });
        },
        launch(argv, environment) {
          return checkLaunch({
            egressLauncher,
            launcher,
            node,
            relayScript,
            bwrap: options.bwrap,
            hosts: request.hosts,
            relaySocket: relay?.socketPath,
            hidden: [stateReal],
            readable,
            writable,
            cwd: request.worktree,
            environmentNames: [
              ...INHERITED_ENVIRONMENT_NAMES,
              ...Object.keys(environment),
            ],
            argv,
          });
        },
        async close() {
          if (relay === undefined) return;
          closeOuterRelay(relay.server);
          await rm(relay.directory, { recursive: true, force: true });
        },
      };
    },
    async sweep() {
      await rm(relayBase, { recursive: true, force: true });
    },
  };
}
