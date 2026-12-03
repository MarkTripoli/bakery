import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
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
};

type LocalEnvironment = {
  descriptor: ExecutionEnvironmentDescriptor;
  readonly directory: string;
};

const WORKSPACE = "workspace";
const PAUSED = "paused";

class EventQueue {
  readonly #events: ExecutionCommandEvent[] = [];
  #wake: (() => void) | undefined;
  #done = false;

  push(event: ExecutionCommandEvent): void {
    this.#events.push(event);
    if (event.kind === "exit") this.#done = true;
    this.#wake?.();
    this.#wake = undefined;
  }

  async *drain(): AsyncGenerator<ExecutionCommandEvent> {
    while (true) {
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
      isAbsolute(path) || fromWorkspace.startsWith("..") ||
      isAbsolute(fromWorkspace)
    ) {
      fail("invalid_request", `path ${path} is outside the workspace.`);
    }
    return target;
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
      await cp(snapshotDirectory, workspace, { recursive: true });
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
    environments.set(environmentId, { descriptor, directory });
    return descriptor;
  }

  async function* run(
    environmentId: string,
    command: ExecutionCommand,
  ): AsyncGenerator<ExecutionCommandEvent> {
    const parsed = ExecutionCommandSchema.safeParse(command);
    if (!parsed.success) fail("invalid_request", parsed.error.message);
    const environment = runningEnvironment(environmentId);
    const cwd = insideWorkspace(environment, parsed.data.cwd ?? ".");
    const [program, ...args] = parsed.data.argv;
    const queue = new EventQueue();
    let sequence = 0;
    const child = spawn(program!, args, {
      cwd,
      env: { ...options.commandEnvironment, ...parsed.data.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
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
      queue.push({
        kind: "output",
        sequence: sequence++,
        stream: "stderr",
        data: `${error.message}\n`,
      });
      queue.push({ kind: "exit", sequence: sequence++, exitCode: 127 });
    });
    child.on("close", (code, signal) => {
      if (spawnFailed) return;
      queue.push({
        kind: "exit",
        sequence: sequence++,
        exitCode: code ?? (signal === null ? 1 : 128),
      });
    });
    try {
      yield* queue.drain();
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }

  return {
    provider,
    capabilities,
    rootDirectory,
    create,
    run,
    async describe(environmentId) {
      await Promise.resolve();
      return environmentOf(environmentId).descriptor;
    },
    async readFile(environmentId, path) {
      const environment = runningEnvironment(environmentId);
      try {
        return new Uint8Array(
          await readFile(insideWorkspace(environment, path)),
        );
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") {
          return fail("invalid_request", `no file ${path}.`);
        }
        throw error;
      }
    },
    async writeFile(environmentId, path, contents) {
      const target = insideWorkspace(runningEnvironment(environmentId), path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents);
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
      await cp(workspace, paused, { recursive: true });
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
      await cp(paused, workspace, { recursive: true });
      await rm(paused, { recursive: true, force: true });
      return withState(environment, "running");
    },
    async snapshot(environmentId): Promise<ExecutionSnapshotDescriptor> {
      requireCapability(self, "snapshot");
      const environment = runningEnvironment(environmentId);
      const snapshotId = randomUUID();
      const target = join(await rootDirectory, "snapshots", snapshotId);
      await cp(join(environment.directory, WORKSPACE), target, {
        recursive: true,
      });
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
      await rm(environment.directory, { recursive: true, force: true });
    },
    async close() {
      for (const environmentId of [...environments.keys()]) {
        environments.delete(environmentId);
        destroyed.add(environmentId);
      }
      snapshots.clear();
      await rm(await rootDirectory, { recursive: true, force: true });
    },
  };
}
