import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readlink,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { constants as osConstants, tmpdir } from "node:os";
import process from "node:process";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type CreateExecutionEnvironmentRequest,
  CreateExecutionEnvironmentRequestSchema,
  EXECUTION_ENVIRONMENT_CAPABILITIES,
  type ExecutionCommand,
  type ExecutionCommandEvent,
  ExecutionCommandSchema,
  type ExecutionEnvironmentCapability,
  type ExecutionEnvironmentDescriptor,
  type ExecutionExposedPort,
  type ExecutionSnapshotDescriptor,
} from "@bakery/contracts/execution-environments";
import {
  executionEnvironmentError,
  type ExecutionEnvironmentPort,
  type ExecutionProviderIdentity,
  requireCapability,
} from "./port.ts";

export const LOCAL_FAKE_PROVIDER_IDENTITY: ExecutionProviderIdentity = Object
  .freeze({ slug: "local-fake", name: "Local sandbox" });

export type LocalFakeProviderHealth =
  | "ok"
  | "down"
  | "credentials_rejected";

export type LocalFakeProviderOptions = {
  readonly provider?: ExecutionProviderIdentity;
  readonly capabilities?: readonly ExecutionEnvironmentCapability[];
  readonly health?: () => LocalFakeProviderHealth;
  readonly rootDirectory?: string;
  readonly now?: () => Date;
  readonly commandEnvironment?: Readonly<Record<string, string>>;
};

export type LocalFakeExecutionEnvironmentPort = ExecutionEnvironmentPort & {
  readonly rootDirectory: Promise<string>;
  close(): Promise<void>;
  trackedProcessGroupCount(environmentId: string): number;
};

type RunningCommand = {
  stop(reason: Error): Promise<void>;
};

type LocalEnvironment = {
  descriptor: ExecutionEnvironmentDescriptor;
  readonly directory: string;
  readonly commands: Set<RunningCommand>;
  readonly processGroups: Set<number>;
};

const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;
const MAX_LINK_HOPS = 40;
const STOP_WAIT_MS = 500;

function killProcessGroup(groupId: number): void {
  try {
    process.kill(-groupId, "SIGKILL");
  } catch (error) {
    if (errorCodeOf(error) === "ESRCH") return;
    try {
      spawnSync("kill", ["-KILL", "--", `-${groupId}`], { stdio: "ignore" });
    } catch {
      return;
    }
  }
}

function processGroupAlive(groupId: number): boolean {
  try {
    process.kill(-groupId, 0);
    return true;
  } catch (error) {
    if (errorCodeOf(error) === "ESRCH") return false;
    try {
      return spawnSync("kill", ["-0", "--", `-${groupId}`], { stdio: "ignore" })
        .status === 0;
    } catch {
      return false;
    }
  }
}

function forgetEmptyProcessGroups(groups: Set<number>): void {
  for (const groupId of groups) {
    if (!processGroupAlive(groupId)) groups.delete(groupId);
  }
}

const COPY_TREE = { recursive: true, verbatimSymlinks: true } as const;

function errorCodeOf(error: unknown): string | undefined {
  return (error as { code?: string }).code;
}

const WORKSPACE = "workspace";
const PAUSED = "paused";

class EventQueue {
  readonly #events: ExecutionCommandEvent[] = [];
  #wake: (() => void) | undefined;
  #done = false;
  #failure: Error | undefined;

  fail(error: Error): void {
    this.#failure = error;
    this.#done = true;
    this.#wake?.();
    this.#wake = undefined;
  }

  push(event: ExecutionCommandEvent): void {
    if (this.#failure !== undefined) return;
    this.#events.push(event);
    if (event.kind === "exit") this.#done = true;
    this.#wake?.();
    this.#wake = undefined;
  }

  async *drain(): AsyncGenerator<ExecutionCommandEvent> {
    while (true) {
      if (this.#failure !== undefined) throw this.#failure;
      const next = this.#events.shift();
      if (next !== undefined) {
        yield next;
        if (next.kind === "exit") return;
        continue;
      }
      if (this.#done) return;
      await new Promise<void>((wake) => {
        this.#wake = wake;
      });
    }
  }
}

export function createLocalFakeExecutionEnvironmentPort(
  options: LocalFakeProviderOptions = {},
): LocalFakeExecutionEnvironmentPort {
  const provider = options.provider ?? LOCAL_FAKE_PROVIDER_IDENTITY;
  const capabilities: ReadonlySet<ExecutionEnvironmentCapability> = new Set(
    options.capabilities ?? EXECUTION_ENVIRONMENT_CAPABILITIES,
  );
  const health = options.health ?? (() => "ok");
  const now = options.now ?? (() => new Date());
  const rootDirectory = options.rootDirectory === undefined
    ? mkdtemp(join(tmpdir(), "bakery-local-sandbox-"))
    : mkdir(options.rootDirectory, { recursive: true }).then(() =>
      options.rootDirectory!
    );
  const environments = new Map<string, LocalEnvironment>();
  const destroyed = new Set<string>();
  const snapshots = new Map<string, string>();
  const self = { provider, capabilities };

  function fail(
    code: Parameters<typeof executionEnvironmentError>[1],
    detail: string,
  ): never {
    throw executionEnvironmentError(provider, code, detail);
  }

  function checkHealth(): void {
    const state = health();
    if (state === "down") {
      fail(
        "provider_unavailable",
        "couldn't start a sandbox: the provider did not answer.",
      );
    }
    if (state === "credentials_rejected") {
      fail(
        "credentials_rejected",
        "couldn't start a sandbox: the provider rejected the API key.",
      );
    }
  }

  function environmentOf(environmentId: string): LocalEnvironment {
    const environment = environments.get(environmentId);
    if (environment !== undefined) return environment;
    if (destroyed.has(environmentId)) {
      fail(
        "environment_destroyed",
        `environment ${environmentId} was destroyed.`,
      );
    }
    return fail("environment_not_found", `no environment ${environmentId}.`);
  }

  function runningEnvironment(environmentId: string): LocalEnvironment {
    const environment = environmentOf(environmentId);
    if (environment.descriptor.state === "paused") {
      fail("environment_paused", `environment ${environmentId} is paused.`);
    }
    return environment;
  }

  function insideWorkspace(
    environment: LocalEnvironment,
    path: string,
  ): string {
    const workspace = join(environment.directory, WORKSPACE);
    const target = resolve(workspace, path);
    const fromWorkspace = relative(workspace, target);
    if (
      isAbsolute(path) || leavesBase(fromWorkspace)
    ) {
      fail("invalid_request", `path ${path} is outside the workspace.`);
    }
    return target;
  }

  function leavesBase(fromBase: string): boolean {
    return isAbsolute(fromBase) || fromBase.split(sep)[0] === "..";
  }

  function within(base: string, target: string): boolean {
    return !leavesBase(relative(base, target));
  }

  function partsOf(path: string): string[] {
    return path.split(sep).filter((part) => part.length > 0 && part !== ".");
  }

  function outsideThroughLink(path: string): never {
    return fail(
      "invalid_request",
      `path ${path} resolves outside the workspace through a link.`,
    );
  }

  async function walkInsideWorkspace(
    workspace: string,
    path: string,
  ): Promise<string> {
    const pending = partsOf(path);
    let current = workspace;
    let hops = 0;
    while (pending.length > 0) {
      const part = pending.shift()!;
      if (part === "..") {
        current = dirname(current);
        if (!within(workspace, current)) outsideThroughLink(path);
        continue;
      }
      const next = join(current, part);
      let entry;
      try {
        entry = await lstat(next);
      } catch (error) {
        if (!["ENOENT", "ENOTDIR"].includes(errorCodeOf(error) ?? "")) {
          throw error;
        }
        if (pending.includes("..")) {
          fail(
            "invalid_request",
            `path ${path} goes through a missing folder or a file before "..".`,
          );
        }
        const rest = join(next, ...pending);
        if (!within(workspace, rest)) outsideThroughLink(path);
        return rest;
      }
      if (!entry.isSymbolicLink()) {
        current = next;
        continue;
      }
      hops += 1;
      if (hops > MAX_LINK_HOPS) {
        fail("invalid_request", `path ${path} goes through a link that loops.`);
      }
      const linkTarget = await readlink(next);
      const targetParts = partsOf(linkTarget);
      if (isAbsolute(linkTarget)) {
        const workspaceParts = partsOf(workspace);
        const startsInWorkspace = workspaceParts.every((workspacePart, index) =>
          targetParts[index] === workspacePart
        );
        if (!startsInWorkspace) outsideThroughLink(path);
        current = workspace;
        targetParts.splice(0, workspaceParts.length);
      }
      pending.unshift(...targetParts);
    }
    if (!within(workspace, current)) outsideThroughLink(path);
    return current;
  }

  async function resolvedInsideWorkspace(
    environment: LocalEnvironment,
    path: string,
  ): Promise<string> {
    insideWorkspace(environment, path);
    try {
      const workspace = await realpath(join(environment.directory, WORKSPACE));
      const target = await walkInsideWorkspace(workspace, path);
      if (/\/\.?$/.test(path)) {
        const isFolder = await stat(target).then(
          (entry) => entry.isDirectory(),
          () => false,
        );
        if (!isFolder) {
          fail(
            "invalid_request",
            `path ${path} ends with / but is not a folder.`,
          );
        }
      }
      return target;
    } catch (error) {
      return fileFailure(error, path);
    }
  }

  function withState(
    environment: LocalEnvironment,
    state: ExecutionEnvironmentDescriptor["state"],
  ): ExecutionEnvironmentDescriptor {
    environment.descriptor = { ...environment.descriptor, state };
    return environment.descriptor;
  }

  async function create(
    request: CreateExecutionEnvironmentRequest,
  ): Promise<ExecutionEnvironmentDescriptor> {
    const parsed = CreateExecutionEnvironmentRequestSchema.safeParse(request);
    if (!parsed.success) fail("invalid_request", parsed.error.message);
    checkHealth();
    const { source, ownership, limits } = parsed.data;
    let snapshotDirectory: string | undefined;
    if (source.kind === "snapshot") {
      requireCapability(self, "create_from_snapshot");
      snapshotDirectory = snapshots.get(source.snapshotId);
      if (snapshotDirectory === undefined) {
        fail("snapshot_not_found", `no snapshot ${source.snapshotId}.`);
      }
    }
    const environmentId = randomUUID();
    const directory = join(await rootDirectory, "environments", environmentId);
    const workspace = join(directory, WORKSPACE);
    if (snapshotDirectory === undefined) {
      await mkdir(workspace, { recursive: true });
    } else {
      await mkdir(directory, { recursive: true });
      await cp(snapshotDirectory, workspace, COPY_TREE);
    }
    const createdAt = now();
    const descriptor: ExecutionEnvironmentDescriptor = {
      environmentId,
      providerSlug: provider.slug,
      state: "running",
      ownership,
      limits,
      createdAt: createdAt.toISOString(),
      expiresAt: new Date(
        createdAt.getTime() + limits.timeLimitSeconds * 1000,
      ).toISOString(),
    };
    environments.set(environmentId, {
      descriptor,
      directory,
      commands: new Set(),
      processGroups: new Set(),
    });
    return descriptor;
  }

  async function* run(
    environmentId: string,
    command: ExecutionCommand,
  ): AsyncGenerator<ExecutionCommandEvent> {
    const parsed = ExecutionCommandSchema.safeParse(command);
    if (!parsed.success) fail("invalid_request", parsed.error.message);
    const environment = runningEnvironment(environmentId);
    const workingDirectory = parsed.data.cwd ?? ".";
    const cwd = await resolvedInsideWorkspace(environment, workingDirectory);
    const cwdIsDirectory = await stat(cwd).then(
      (entry) => entry.isDirectory(),
      () => false,
    );
    if (!cwdIsDirectory) {
      fail(
        "invalid_request",
        `working directory ${workingDirectory} does not exist in the workspace.`,
      );
    }
    await access(cwd, fsConstants.X_OK).catch((error) =>
      fileFailure(error, workingDirectory)
    );
    const [program, ...args] = parsed.data.argv;
    const queue = new EventQueue();
    let sequence = 0;
    const child = spawn(program!, args, {
      cwd,
      env: { ...options.commandEnvironment, ...parsed.data.env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const exited = new Promise<void>((settle) => child.once("exit", settle));
    if (child.pid !== undefined) environment.processGroups.add(child.pid);
    const killGroup = () => {
      if (child.pid === undefined) return;
      killProcessGroup(child.pid);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    };
    const runningCommand: RunningCommand = {
      async stop(reason) {
        queue.fail(reason);
        killGroup();
        child.stdout.destroy();
        child.stderr.destroy();
        if (child.pid === undefined) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          exited,
          new Promise<void>((settle) => {
            timer = setTimeout(settle, STOP_WAIT_MS);
          }),
        ]);
        clearTimeout(timer);
      },
    };
    environment.commands.add(runningCommand);
    const decoders = {
      stdout: new TextDecoder(),
      stderr: new TextDecoder(),
    };
    for (const stream of ["stdout", "stderr"] as const) {
      child[stream].on("data", (chunk: Uint8Array) => {
        const data = decoders[stream].decode(chunk, { stream: true });
        if (data.length > 0) {
          queue.push({ kind: "output", sequence: sequence++, stream, data });
        }
      });
    }
    let spawnFailed = false;
    child.on("error", (error) => {
      spawnFailed = true;
      environment.commands.delete(runningCommand);
      const reason = errorCodeOf(error) === "ENOENT"
        ? "was not found on the PATH"
        : "could not start here";
      queue.fail(
        executionEnvironmentError(
          provider,
          "invalid_request",
          `program ${program} ${reason}.`,
        ),
      );
    });
    child.on("close", (code, signal) => {
      environment.commands.delete(runningCommand);
      forgetEmptyProcessGroups(environment.processGroups);
      if (spawnFailed) return;
      for (const stream of ["stdout", "stderr"] as const) {
        const data = decoders[stream].decode();
        if (data.length > 0) {
          queue.push({ kind: "output", sequence: sequence++, stream, data });
        }
      }
      queue.push({
        kind: "exit",
        sequence: sequence++,
        exitCode: code ??
          (signal === null ? 1 : 128 + osConstants.signals[signal]),
      });
    });
    try {
      yield* queue.drain();
    } finally {
      environment.commands.delete(runningCommand);
      if (child.exitCode === null && child.signalCode === null) killGroup();
    }
  }

  async function stopCommands(
    environment: LocalEnvironment,
    reason: Error,
  ): Promise<void> {
    await Promise.all(
      [...environment.commands].map((command) => command.stop(reason)),
    );
    environment.commands.clear();
    forgetEmptyProcessGroups(environment.processGroups);
    for (const groupId of environment.processGroups) killProcessGroup(groupId);
    environment.processGroups.clear();
  }

  function fileFailure(error: unknown, path: string): never {
    const code = errorCodeOf(error);
    if (code === "ENOENT") fail("invalid_request", `no file ${path}.`);
    if (code === "EISDIR") {
      fail("invalid_request", `${path} is a folder, not a file.`);
    }
    if (code === "ENOTDIR" || code === "EEXIST") {
      fail(
        "invalid_request",
        `${path} goes through a file where a folder is needed.`,
      );
    }
    if (code === "ELOOP") {
      fail("invalid_request", `path ${path} goes through a link that loops.`);
    }
    if (code === "ENAMETOOLONG") {
      fail("invalid_request", `path ${path} has a name that is too long.`);
    }
    if (code === "EACCES" || code === "EPERM") {
      fail("invalid_request", `${path} can't be opened: permission denied.`);
    }
    if (typeof code === "string" && /^E[A-Z]+$/.test(code)) {
      fail(
        "provider_unavailable",
        `the sandbox couldn't use ${path} right now (${code}).`,
      );
    }
    throw error;
  }

  return {
    provider,
    capabilities,
    rootDirectory,
    create,
    run,
    trackedProcessGroupCount(environmentId) {
      return environmentOf(environmentId).processGroups.size;
    },
    async describe(environmentId) {
      await Promise.resolve();
      return environmentOf(environmentId).descriptor;
    },
    async readFile(environmentId, path) {
      const environment = runningEnvironment(environmentId);
      const target = await resolvedInsideWorkspace(environment, path);
      try {
        const handle = await open(target, fsConstants.O_RDONLY | NO_FOLLOW);
        try {
          return new Uint8Array(await handle.readFile());
        } finally {
          await handle.close();
        }
      } catch (error) {
        return fileFailure(error, path);
      }
    },
    async writeFile(environmentId, path, contents) {
      const target = await resolvedInsideWorkspace(
        runningEnvironment(environmentId),
        path,
      );
      try {
        await mkdir(dirname(target), { recursive: true });
        const handle = await open(
          target,
          fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC |
            NO_FOLLOW,
          0o644,
        );
        try {
          await handle.writeFile(contents);
        } finally {
          await handle.close();
        }
      } catch (error) {
        fileFailure(error, path);
      }
    },
    async exposePort(environmentId, port): Promise<ExecutionExposedPort> {
      await Promise.resolve();
      requireCapability(self, "expose_port");
      runningEnvironment(environmentId);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        fail("invalid_request", `port ${port} is not a TCP port.`);
      }
      return { port, url: `http://127.0.0.1:${port}/` };
    },
    async pause(environmentId) {
      requireCapability(self, "pause_resume");
      const environment = runningEnvironment(environmentId);
      const workspace = join(environment.directory, WORKSPACE);
      const paused = join(environment.directory, PAUSED);
      await stopCommands(
        environment,
        executionEnvironmentError(
          provider,
          "environment_paused",
          `environment ${environmentId} was paused while this command ran; it was stopped.`,
        ),
      );
      await cp(workspace, paused, COPY_TREE);
      await rm(workspace, { recursive: true, force: true });
      return withState(environment, "paused");
    },
    async resume(environmentId) {
      requireCapability(self, "pause_resume");
      const environment = environmentOf(environmentId);
      if (environment.descriptor.state !== "paused") {
        fail(
          "environment_not_paused",
          `environment ${environmentId} is not paused.`,
        );
      }
      const workspace = join(environment.directory, WORKSPACE);
      const paused = join(environment.directory, PAUSED);
      await cp(paused, workspace, COPY_TREE);
      await rm(paused, { recursive: true, force: true });
      return withState(environment, "running");
    },
    async snapshot(environmentId): Promise<ExecutionSnapshotDescriptor> {
      requireCapability(self, "snapshot");
      const environment = runningEnvironment(environmentId);
      const snapshotId = randomUUID();
      const target = join(await rootDirectory, "snapshots", snapshotId);
      await cp(join(environment.directory, WORKSPACE), target, COPY_TREE);
      snapshots.set(snapshotId, target);
      return {
        snapshotId,
        environmentId,
        providerSlug: provider.slug,
        createdAt: now().toISOString(),
      };
    },
    async destroy(environmentId) {
      const environment = environmentOf(environmentId);
      environments.delete(environmentId);
      destroyed.add(environmentId);
      environment.descriptor = {
        ...environment.descriptor,
        state: "destroyed",
      };
      await stopCommands(
        environment,
        executionEnvironmentError(
          provider,
          "environment_destroyed",
          `environment ${environmentId} was destroyed while this command ran; it was stopped.`,
        ),
      );
      await rm(environment.directory, { recursive: true, force: true });
    },
    async close() {
      for (const [environmentId, environment] of [...environments]) {
        await stopCommands(
          environment,
          executionEnvironmentError(
            provider,
            "environment_destroyed",
            `environment ${environmentId} was closed while this command ran.`,
          ),
        );
        environments.delete(environmentId);
        destroyed.add(environmentId);
      }
      snapshots.clear();
      await rm(await rootDirectory, { recursive: true, force: true });
    },
  };
}
