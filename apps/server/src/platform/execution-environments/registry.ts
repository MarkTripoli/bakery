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

export type HostedProviderOptions = {
  readonly apiKey: string | null;
  readonly region: string | null;
};

export const LOCAL_FAKE_EXECUTION_PROVIDER = Object.freeze(
  {
    identity: LOCAL_FAKE_PROVIDER_IDENTITY,
    needsHostedAccount: false,
    createPort: (options: LocalFakeProviderOptions) =>
      createLocalFakeExecutionEnvironmentPort(options),
  } as const satisfies ExecutionProviderEntry<LocalFakeProviderOptions>,
);

export const DEPLOYED_EXECUTION_PROVIDERS: readonly ExecutionProviderEntry<
  HostedProviderOptions
>[] = Object.freeze([]);

export const LOCAL_DEVELOPMENT_EXECUTION_PROVIDERS = Object.freeze(
  [LOCAL_FAKE_EXECUTION_PROVIDER] as const,
);

export type ExecutionProviderAudience = "deployed" | "local_development";

type AnyExecutionProviderEntry =
  | typeof DEPLOYED_EXECUTION_PROVIDERS[number]
  | typeof LOCAL_DEVELOPMENT_EXECUTION_PROVIDERS[number];

export function executionProvidersFor(
  audience: ExecutionProviderAudience,
): readonly AnyExecutionProviderEntry[] {
  return audience === "deployed" ? DEPLOYED_EXECUTION_PROVIDERS : [
    ...DEPLOYED_EXECUTION_PROVIDERS,
    ...LOCAL_DEVELOPMENT_EXECUTION_PROVIDERS,
  ];
}

export function deployedExecutionProviderSlugs(): readonly string[] {
  return DEPLOYED_EXECUTION_PROVIDERS.map((entry) => entry.identity.slug);
}

export function executionProviderForSlug(
  slug: string,
  audience: ExecutionProviderAudience = "deployed",
): AnyExecutionProviderEntry | undefined {
  return executionProvidersFor(audience).find((entry) =>
    entry.identity.slug === slug
  );
}

export function executionProviderDefects(
  identities: readonly ExecutionProviderIdentity[] = executionProvidersFor(
    "local_development",
  ).map((entry) => entry.identity),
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
