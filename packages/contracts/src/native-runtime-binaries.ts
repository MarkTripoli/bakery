export const NATIVE_NODE_SETTING = "BAKERY_NODE";
export const NATIVE_BWRAP_SETTING = "BAKERY_WORKER_BWRAP";
export const NATIVE_NODE_FALLBACK = "/usr/bin/node";
export const NATIVE_BWRAP_FALLBACK = "/usr/bin/bwrap";
export const WORKER_BWRAP_DEFAULT = "/usr/lib/bakery-worker/bwrap";

const UNTRUSTED_WRITE_BITS = 0o022;

export type NativeBinaryFacts = Readonly<{
  isFile: boolean;
  mode: number;
}>;

export type NativeBinaryProbe = Readonly<{
  realpath: (path: string) => Promise<string>;
  stat: (path: string) => Promise<NativeBinaryFacts>;
  isExecutable: (path: string) => Promise<boolean>;
}>;

export type NativeBinarySource = "setting" | "path" | "fallback";

export type ResolvedNativeBinary = Readonly<{
  path: string;
  source: NativeBinarySource;
}>;

export class NativeBinaryError extends Error {
  readonly setting: string;

  constructor(message: string, setting: string) {
    super(message);
    this.name = "NativeBinaryError";
    this.setting = setting;
  }
}

export type ResolveNativeBinaryOptions = Readonly<{
  name: string;
  setting: string;
  configured?: string | undefined;
  searchPath?: string | undefined;
  fallback: string;
  probe: NativeBinaryProbe;
}>;

function searchCandidates(name: string, searchPath: string): string[] {
  const candidates: string[] = [];
  for (const entry of searchPath.split(":")) {
    if (!entry.startsWith("/")) continue;
    candidates.push(`${entry.replace(/\/+$/, "")}/${name}`);
  }
  return candidates;
}

async function inspectCandidate(
  candidate: string,
  explicit: boolean,
  probe: NativeBinaryProbe,
): Promise<string | undefined> {
  let real: string;
  try {
    real = await probe.realpath(candidate);
  } catch {
    return undefined;
  }
  if (!real.startsWith("/")) return undefined;
  let facts: NativeBinaryFacts;
  try {
    facts = await probe.stat(real);
  } catch {
    return undefined;
  }
  if (!facts.isFile) return undefined;
  if (!(await probe.isExecutable(real))) return undefined;
  if (!explicit && (facts.mode & UNTRUSTED_WRITE_BITS) !== 0) return undefined;
  return real;
}

export async function resolveNativeBinary(
  options: ResolveNativeBinaryOptions,
): Promise<ResolvedNativeBinary> {
  const configured = options.configured?.trim();
  if (configured) {
    if (!configured.startsWith("/")) {
      throw new NativeBinaryError(
        `${options.setting} must be an absolute path, got ${configured}`,
        options.setting,
      );
    }
    const real = await inspectCandidate(configured, true, options.probe);
    if (real === undefined) {
      throw new NativeBinaryError(
        `${options.setting}=${configured} is not an executable regular file; set ${options.setting} to the absolute path of ${options.name}`,
        options.setting,
      );
    }
    return { path: real, source: "setting" };
  }
  if (options.searchPath) {
    for (
      const candidate of searchCandidates(options.name, options.searchPath)
    ) {
      const real = await inspectCandidate(candidate, false, options.probe);
      if (real !== undefined) return { path: real, source: "path" };
    }
  }
  const real = await inspectCandidate(options.fallback, false, options.probe);
  if (real !== undefined) return { path: real, source: "fallback" };
  throw new NativeBinaryError(
    `${options.name} was not found in PATH or at ${options.fallback}; set ${options.setting} to the absolute path of ${options.name}`,
    options.setting,
  );
}

export function resolveNativeNode(
  environment: Readonly<Record<string, string | undefined>>,
  probe: NativeBinaryProbe,
): Promise<ResolvedNativeBinary> {
  return resolveNativeBinary({
    name: "node",
    setting: NATIVE_NODE_SETTING,
    configured: environment[NATIVE_NODE_SETTING],
    searchPath: environment.PATH,
    fallback: NATIVE_NODE_FALLBACK,
    probe,
  });
}

export function resolveNativeBwrap(
  environment: Readonly<Record<string, string | undefined>>,
  probe: NativeBinaryProbe,
): Promise<ResolvedNativeBinary> {
  return resolveNativeBinary({
    name: "bwrap",
    setting: NATIVE_BWRAP_SETTING,
    configured: environment[NATIVE_BWRAP_SETTING],
    fallback: NATIVE_BWRAP_FALLBACK,
    probe,
  });
}
