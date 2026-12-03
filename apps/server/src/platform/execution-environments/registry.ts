import {
  createLocalFakeExecutionEnvironmentPort,
  LOCAL_FAKE_PROVIDER_IDENTITY,
  type LocalFakeProviderOptions,
} from "./local-fake.ts";
import type {
  ExecutionEnvironmentPort,
  ExecutionProviderIdentity,
} from "./port.ts";

export type ExecutionProviderEntry<Options> = {
  readonly identity: ExecutionProviderIdentity;
  readonly needsHostedAccount: boolean;
  readonly createPort: (options: Options) => ExecutionEnvironmentPort;
};

export const LOCAL_FAKE_EXECUTION_PROVIDER = Object.freeze(
  {
    identity: LOCAL_FAKE_PROVIDER_IDENTITY,
    needsHostedAccount: false,
    createPort: (options: LocalFakeProviderOptions) =>
      createLocalFakeExecutionEnvironmentPort(options),
  } as const satisfies ExecutionProviderEntry<LocalFakeProviderOptions>,
);

export const EXECUTION_PROVIDERS = Object.freeze(
  [LOCAL_FAKE_EXECUTION_PROVIDER] as const,
);

export type DeployedExecutionProviderSlug =
  typeof EXECUTION_PROVIDERS[number]["identity"]["slug"];

const BY_SLUG: ReadonlyMap<string, typeof EXECUTION_PROVIDERS[number]> =
  new Map(
    EXECUTION_PROVIDERS.map((entry) => [entry.identity.slug, entry]),
  );

export function deployedExecutionProviderSlugs(): readonly string[] {
  return EXECUTION_PROVIDERS.map((entry) => entry.identity.slug);
}

export function executionProviderForSlug(
  slug: string,
): typeof EXECUTION_PROVIDERS[number] | undefined {
  return BY_SLUG.get(slug);
}

export function executionProviderDefects(
  identities: readonly ExecutionProviderIdentity[] = EXECUTION_PROVIDERS.map((
    entry,
  ) => entry.identity),
): string[] {
  const defects: string[] = [];
  const seen = new Set<string>();
  for (const identity of identities) {
    if (seen.has(identity.slug)) {
      defects.push(
        `Two execution providers share the slug ${identity.slug}; the second would shadow the first.`,
      );
    }
    seen.add(identity.slug);
    if (!/^[a-z][a-z0-9-]*$/.test(identity.slug)) {
      defects.push(
        `Execution provider slug ${identity.slug} is not a lowercase identifier.`,
      );
    }
    if (identity.name.trim().length === 0) {
      defects.push(
        `Execution provider ${identity.slug} has no name to show in errors.`,
      );
    }
  }
  return defects;
}
