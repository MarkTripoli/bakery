import {
  type CreateExecutionEnvironmentRequest,
  type ExecutionCommand,
  type ExecutionCommandEvent,
  type ExecutionEnvironmentCapability,
  type ExecutionEnvironmentDescriptor,
  type ExecutionEnvironmentErrorCode,
  type ExecutionEnvironmentFailure,
  type ExecutionExposedPort,
  type ExecutionSnapshotDescriptor,
} from "@bakery/contracts/execution-environments";

export type ExecutionProviderIdentity = {
  readonly slug: string;
  readonly name: string;
};

export interface ExecutionEnvironmentPort {
  readonly provider: ExecutionProviderIdentity;
  readonly capabilities: ReadonlySet<ExecutionEnvironmentCapability>;
  create(
    request: CreateExecutionEnvironmentRequest,
  ): Promise<ExecutionEnvironmentDescriptor>;
  describe(environmentId: string): Promise<ExecutionEnvironmentDescriptor>;
  run(
    environmentId: string,
    command: ExecutionCommand,
  ): AsyncIterable<ExecutionCommandEvent>;
  readFile(environmentId: string, path: string): Promise<Uint8Array>;
  writeFile(
    environmentId: string,
    path: string,
    contents: Uint8Array,
  ): Promise<void>;
  exposePort(
    environmentId: string,
    port: number,
  ): Promise<ExecutionExposedPort>;
  pause(environmentId: string): Promise<ExecutionEnvironmentDescriptor>;
  resume(environmentId: string): Promise<ExecutionEnvironmentDescriptor>;
  snapshot(environmentId: string): Promise<ExecutionSnapshotDescriptor>;
  destroy(environmentId: string): Promise<void>;
}

export class ExecutionEnvironmentError extends Error {
  override readonly name = "ExecutionEnvironmentError";
  readonly failure: ExecutionEnvironmentFailure;

  constructor(failure: ExecutionEnvironmentFailure) {
    super(`${failure.message} ${failure.fix}`);
    this.failure = Object.freeze({ ...failure });
  }

  get code(): ExecutionEnvironmentErrorCode {
    return this.failure.code;
  }

  get providerSlug(): string {
    return this.failure.providerSlug;
  }
}

const FIXES: Readonly<Record<ExecutionEnvironmentErrorCode, string>> = {
  unsupported_capability:
    "Choose a provider that supports it, or run the step without it.",
  environment_not_found:
    "Start a new environment; this one was never created by this provider.",
  environment_destroyed:
    "Start a new environment; a destroyed one cannot be used again.",
  environment_paused: "Resume the environment first, then try again.",
  environment_not_paused: "Only a paused environment can be resumed.",
  snapshot_not_found: "Take a new snapshot, or start from an image instead.",
  invalid_request: "Correct the request and try again.",
  provider_unavailable:
    "Check that the provider is up and reachable from Bakery, then try again.",
  credentials_rejected:
    "Enter a new API key for the provider in Settings, then try again.",
};

export function executionEnvironmentError(
  provider: ExecutionProviderIdentity,
  code: ExecutionEnvironmentErrorCode,
  detail: string,
): ExecutionEnvironmentError {
  return new ExecutionEnvironmentError({
    code,
    providerSlug: provider.slug,
    providerName: provider.name,
    message: `${provider.name}: ${detail}`,
    fix: FIXES[code],
  });
}

export function unsupportedCapability(
  provider: ExecutionProviderIdentity,
  capability: ExecutionEnvironmentCapability,
): ExecutionEnvironmentError {
  return executionEnvironmentError(
    provider,
    "unsupported_capability",
    `this provider can't do ${capability.replaceAll("_", " ")}.`,
  );
}

export function requireCapability(
  port: Pick<ExecutionEnvironmentPort, "provider" | "capabilities">,
  capability: ExecutionEnvironmentCapability,
): void {
  if (!port.capabilities.has(capability)) {
    throw unsupportedCapability(port.provider, capability);
  }
}
