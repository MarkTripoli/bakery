import type { Server, Socket } from "node:net";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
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
import { type EgressEndpoint, serveOuterRelay } from "./egress.ts";

export const CHECK_CACHE_DIRECTORY = "check-caches";
export const CHECK_RELAY_DIRECTORY = "check-relays";
export const CHECK_CACHE_MAX_BYTES = 8 * 1024 * 1024 * 1024;

const REPOSITORY_KEY = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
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
  environment: Readonly<Record<string, string>>;
}>;

async function treeBytes(path: string, limit: number): Promise<number> {
  let total = 0;
  const pending = [path];
  while (pending.length > 0 && total <= limit) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(entryPath);
      else if (entry.isFile()) total += (await lstat(entryPath)).size;
    }
  }
  return total;
}

export function checkCacheEnvironment(
  directory: string,
): Readonly<Record<string, string>> {
  return Object.freeze({
    npm_config_cache: join(directory, CACHE_PARTS.npm),
    XDG_CACHE_HOME: join(directory, CACHE_PARTS.xdg),
    DENO_DIR: join(directory, CACHE_PARTS.deno),
    npm_config_store_dir: join(directory, CACHE_PARTS.pnpmStore),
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

export async function prepareCheckCache(
  stateDir: string,
  repositoryId: string,
  maxBytes: number = CHECK_CACHE_MAX_BYTES,
): Promise<CheckCache> {
  if (!REPOSITORY_KEY.test(repositoryId)) {
    throw new CheckNetworkUnavailableError("the repository id is not a uuid");
  }
  await createPrivateDirectory(join(stateDir, CHECK_CACHE_DIRECTORY));
  const directory = join(stateDir, CHECK_CACHE_DIRECTORY, repositoryId);
  await createCacheDirectories(directory);
  if (await treeBytes(directory, maxBytes) > maxBytes) {
    await rm(directory, { recursive: true, force: true });
    await createCacheDirectories(directory);
  }
  return { directory, environment: checkCacheEnvironment(directory) };
}

export type CheckLauncherInput = Readonly<{
  egressLauncher: string;
  launcher: string;
  node: string;
  relayScript: string;
  bwrap?: string;
  hosts: readonly string[];
  relaySocket?: string;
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

export function checkLaunch(input: CheckLauncherInput): CheckLaunch {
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
  if (input.hosts.length === 0) {
    return {
      executable: input.launcher,
      args: [...bwrap, ...sandbox, "--no-net", "--", ...input.argv],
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
      checkEgressList(input.hosts),
      ...(input.relaySocket === undefined
        ? []
        : ["--relay-socket", input.relaySocket]),
      "--",
      ...bwrap,
      ...sandbox,
      "--",
      ...input.argv,
    ],
  };
}

export type CheckNetworkSession = Readonly<{
  launch: (
    argv: readonly string[],
    environment: Readonly<Record<string, string>>,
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
  register?: (token: string) => Promise<boolean>;
  dial?: (token: string, host: string, port: number) => Promise<Socket>;
}>;

export function gatewayConfigured(netAllow: string | undefined): boolean {
  return (netAllow ?? "").split(",").some((entry) =>
    entry.trim() === EGRESS_GATEWAY_KEY
  );
}

function inside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}/`);
}

async function worktreeAdministration(
  worktree: string,
): Promise<string | undefined> {
  try {
    const text = await readFile(join(worktree, ".git"), "utf8");
    const target = /^gitdir:\s*(\/\S.*)$/m.exec(text)?.[1]?.trim();
    return target === undefined ? undefined : await realpath(target);
  } catch {
    return undefined;
  }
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
    ? (options.register ?? registerWithGateway)(token)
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
      const administration = await worktreeAdministration(request.worktree);
      const relay = await startRelay(request.hosts);
      const readable = inside(stateReal, repositoryReal)
        ? [repositoryReal]
        : [];
      const writable = [
        await realpath(request.attemptRoot),
        await realpath(request.cacheDirectory),
        ...(administration === undefined ? [] : [administration]),
      ];
      return {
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
          relay.server.close();
          await rm(relay.directory, { recursive: true, force: true });
        },
      };
    },
    async sweep() {
      await rm(relayBase, { recursive: true, force: true });
    },
  };
}
