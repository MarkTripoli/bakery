import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import {
  harnessCapability,
  TOOL_GATEWAY_CAPABILITY,
} from "@bakery/contracts/workflow-action-registry";
import { jobHarnessOf } from "./harness-dispatch.ts";
import { GIT_EXECUTABLE } from "./git-executable.ts";
import {
  parseStdioAllowlist,
  stdioInstalledCopy,
  stdioWorkDir,
} from "./stdio-mcp.ts";
import { endpointKey, parseEgressList } from "./egress.ts";
import { EGRESS_GATEWAY_KEY } from "./egress-gateway.ts";
import { SCRIPT_EXECUTABLE } from "./script-executable.ts";
import {
  ANDROID_EMULATOR_CAPABILITY,
  ANDROID_EMULATOR_TOOLCHAIN,
  type AndroidEmulatorSetup,
  androidLaunchGrants,
  probeAndroidEmulator,
} from "./android-emulator.ts";
import { DF_EXECUTABLE } from "./machine-checks.ts";
import { assertAbsolutePath } from "./storage.ts";
import {
  HARNESS_DEFAULT_TIME_LIMIT_MS,
  WORKER_SPOOL_MIN_BYTES,
  WORKER_SPOOL_MIN_RECORDS,
} from "./types.ts";
import {
  readSentryConfig,
  SENTRY_WORKER_ENVIRONMENT_NAMES,
  type SentryConfig,
} from "@bakery/config/sentry";
import {
  DEVELOPMENT_WORKER_VERSION,
  isFullCommit,
  workerBuildVersionOf,
} from "@bakery/config/worker-build";

export const AGENTS_CHANGED_EXIT_CODE = 75;

export type CodingHarnessConfig = {
  /** Stable adapter identifier selected by the enabled environment prefix. */
  name: string;
  executable: string;
  timeLimitMs: number;
  repository: string;
  /** Harness-specific model selector; each adapter validates its own vocabulary. */
  model?: string;
  /** Reasoning-effort selector; adapters that do not support one fault truthfully. */
  effort?: string;
};

type HarnessSettings = Omit<CodingHarnessConfig, "name">;

const CODING_HARNESS_ENVIRONMENT_PREFIXES = [
  "CODEX",
  "PI",
  "CLAUDE",
] as const;

const CODING_HARNESS_ENVIRONMENT_NAMES = CODING_HARNESS_ENVIRONMENT_PREFIXES
  .flatMap((prefix) => [
    `BAKERY_${prefix}_HARNESS`,
    `BAKERY_${prefix}_HARNESS_REPOSITORY`,
    `BAKERY_${prefix}_HARNESS_EXECUTABLE`,
    `BAKERY_${prefix}_HARNESS_TIME_LIMIT_MS`,
    `BAKERY_${prefix}_HARNESS_MODEL`,
    `BAKERY_${prefix}_HARNESS_EFFORT`,
  ]);
/**
 * Upper bound for the heartbeat interval. The server judges a host stale after
 * 30 s without a heartbeat and the claim gate refuses stale hosts, so the
 * interval stays well below that threshold (about two thirds) to leave margin
 * for network and scheduling delay.
 */
export const MAX_HEARTBEAT_INTERVAL_MS = 20_000;
const WORKER_ENVIRONMENTS: Record<WorkerConfig["environment"], true> = {
  development: true,
  test: true,
  production: true,
};

export type WorkerConfig = {
  sentry?: SentryConfig;
  agentInstallation?: AgentInstallation;
  environment: "development" | "test" | "production";
  serverUrl: string;
  version: string;
  name: string;
  os: "linux" | "macos";
  architecture: string;
  /**
   * The worker's own Bakery-managed release for remote maintenance
   * (`BAKERY_WORKER_RELEASE_ROOT`): release folders and the `current` link.
   * Staging reads only from the fixed local `BAKERY_WORKER_RELEASE_SOURCE_DIR`
   * the operator or installer fills; there is no download. Unset means the
   * host has no managed components.
   */
  maintenanceRelease?: { root: string; sourceDir: string };
  capabilities: string[];
  /** Steering capabilities the harness adapters advertise; empty accepts only cancel. */
  adapterCapabilities?: string[];
  toolchainVersions: Record<string, string>;
  androidEmulator?: AndroidEmulatorSetup;
  slots: number;
  enrollmentToken?: string;
  enrollmentTokenPath?: string;
  enrollmentTokenFromDescriptor?: boolean;
  stateDir: string;
  nativeCgroupRoot?: string;
  registrationPath: string;
  spoolPath: string;
  heartbeatIntervalMs: number;
  claimBackoffBaseMs: number;
  claimBackoffMaxMs: number;
  requestTimeoutMs: number;
  drainTimeoutMs: number;
  terminationGraceMs: number;
  spoolMaxRecords: number;
  spoolMaxBytes: number;
  outputRedactionSecrets?: string[];
  mcpStdioAllowlist?: string[];
  mcpStdioWorkDir?: string;
  shutdownReceiptLaunchId?: string;
  /** Test-only directory the scripted harness uses for its start and release files. */
  scriptedHarnessDir?: string;
  codingHarness?: CodingHarnessConfig;
  codingHarnesses?: readonly CodingHarnessConfig[];
  checkBwrap?: string;
  /**
   * Directory holding the Claude Code credentials, for the claude harness only:
   * `BAKERY_CLAUDE_AUTH_SOURCE_DIR`, else `$HOME/.claude`. Feeds both the
   * harness auth copy and the `capability:model` readiness check.
   */
  claudeAuthSourceDir?: string;
  /** `BAKERY_CLAUDE_COORDINATOR_TIME_LIMIT_MS`, 1000-3600000; claude harness only. */
  claudeCoordinatorTimeLimitMs?: number;
  /** `BAKERY_CLAUDE_COORDINATOR_EFFORT`; validated against the CLI vocabulary at startup. */
  claudeCoordinatorEffort?: string;
  /**
   * Directory holding the Codex `auth.json`, for the codex harness only:
   * `BAKERY_CODEX_AUTH_SOURCE_DIR`, else `CODEX_HOME`, else `$HOME/.codex`.
   * The harness copies only `auth.json` into the isolated per-attempt home.
   */
  codexAuthSourceDir?: string;
  /**
   * Legacy Codex-shaped view retained for existing callers and keys.
   * Production Codex selection uses the shared `codingHarness` value.
   */
  codexHarness?: HarnessSettings;
};

function harnessName(prefix: string): string {
  return prefix.toLowerCase().replaceAll("_", "-");
}

function harnessDefaultExecutable(prefix: string): string {
  return prefix === "CLAUDE" ? "claude" : prefix.toLowerCase();
}

function enabledHarnessPrefixes(
  env: Record<string, string | undefined>,
): string[] {
  return Object.entries(env).flatMap(([name, value]) => {
    const match = /^BAKERY_([A-Z][A-Z0-9_]*)_HARNESS$/.exec(name);
    return match && value?.trim() === "1" ? [match[1]] : [];
  }).sort();
}

function readHarnessSettings(
  env: Record<string, string | undefined>,
  prefix: string,
): HarnessSettings {
  const base = `BAKERY_${prefix}_HARNESS`;
  const repositoryKey = `${base}_REPOSITORY`;
  const executableKey = `${base}_EXECUTABLE`;
  const timeLimitKey = `${base}_TIME_LIMIT_MS`;
  const repository = assertAbsolutePath(
    env[repositoryKey]?.trim() || "",
    repositoryKey,
  );
  const executable = env[executableKey]?.trim() ||
    harnessDefaultExecutable(prefix);
  const timeLimitText = env[timeLimitKey]?.trim();
  const timeLimitMs = timeLimitText
    ? Number.parseInt(timeLimitText, 10)
    : HARNESS_DEFAULT_TIME_LIMIT_MS;
  if (
    !Number.isSafeInteger(timeLimitMs) || timeLimitMs < 1_000 ||
    timeLimitMs > 3_600_000
  ) {
    throw new Error(`${timeLimitKey}_INVALID`);
  }
  const modelKey = `${base}_MODEL`;
  const effortKey = `${base}_EFFORT`;
  const model = env[modelKey]?.trim();
  const effort = env[effortKey]?.trim();
  for (
    const [key, value] of [[modelKey, model], [effortKey, effort]] as const
  ) {
    if (value !== undefined && !/^[a-zA-Z0-9._:\/-]{1,100}$/.test(value)) {
      throw new Error(`${key}_INVALID`);
    }
  }
  return {
    executable,
    timeLimitMs,
    repository,
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
  };
}

function rejectUnenabledHarnessRepositories(
  env: Record<string, string | undefined>,
): void {
  for (const [name, value] of Object.entries(env)) {
    const match = /^BAKERY_([A-Z][A-Z0-9_]*)_HARNESS_REPOSITORY$/.exec(name);
    if (
      match && value?.trim() &&
      env[`BAKERY_${match[1]}_HARNESS`]?.trim() !== "1"
    ) {
      throw new Error(`${name}_WITHOUT_ENABLE`);
    }
  }
}

const INSTALLABLE_AGENTS = [
  { prefix: "CLAUDE", program: "claude" },
  { prefix: "CODEX", program: "codex" },
  { prefix: "PI", program: "pi" },
] as const;

function isRunnableFile(path: string): boolean {
  try {
    const info = statSync(path);
    return info.isFile() && (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function programCandidates(
  searchPath: string | undefined,
  program: string,
): string[] {
  return (searchPath ?? "").split(":")
    .filter((directory) =>
      directory.startsWith("/") && !directory.includes(",")
    )
    .map((directory) => join(directory, program));
}

function codexRuntimeReadPaths(executable: string): string[] {
  const directory = dirname(executable);
  const paths = [
    join(directory, "codex-code-mode-host"),
    join(directory, "../codex-path"),
    join(directory, "../codex-resources"),
  ];
  try {
    if (lstatSync(executable).isSymbolicLink()) {
      const realExecutable = realpathSync(executable);
      paths.push(
        realExecutable,
        join(dirname(realExecutable), "codex-code-mode-host"),
        join(dirname(realExecutable), "../codex-path"),
        join(dirname(realExecutable), "../codex-resources"),
      );
    }
  } catch {
    return paths;
  }
  return paths;
}

function codexExecutableCandidates(
  env: Record<string, string | undefined>,
): string[] {
  const candidates = programCandidates(env.PATH, "codex");
  const configured = env.BAKERY_CODEX_HARNESS_EXECUTABLE?.trim();
  if (!configured) return candidates;
  return [
    ...new Set([
      ...candidates,
      ...(configured.startsWith("/")
        ? [configured]
        : programCandidates(env.PATH, configured)),
    ]),
  ];
}

export function installedPath(
  searchPath: string | undefined,
  program: string,
): string | undefined {
  return programCandidates(searchPath, program).find(isRunnableFile);
}

function autodetectableAgents(env: Record<string, string | undefined>) {
  if (!env.BAKERY_WORKER_AGENT_WORKSPACE?.trim()) return [];
  return INSTALLABLE_AGENTS.filter((agent) =>
    env[`BAKERY_${agent.prefix}_HARNESS`] === undefined
  );
}

function installedAgents(env: Record<string, string | undefined>) {
  return autodetectableAgents(env).filter((agent) =>
    installedPath(env.PATH, agent.program) !== undefined
  );
}

export type AgentInstallation = Readonly<{
  searchPath: string | undefined;
  programs: readonly string[];
  found: string;
}>;

export function installationOf(
  searchPath: string | undefined,
  programs: readonly string[],
): string {
  return programs
    .map((program) => installedPath(searchPath, program) ?? "")
    .join("\n");
}

function agentInstallation(
  env: Record<string, string | undefined>,
): AgentInstallation | undefined {
  const programs = autodetectableAgents(env).map((agent) => agent.program);
  if (programs.length === 0) return undefined;
  return {
    searchPath: env.PATH,
    programs,
    found: installationOf(env.PATH, programs),
  };
}

function withInstalledAgents(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const workspace = env.BAKERY_WORKER_AGENT_WORKSPACE?.trim();
  if (!workspace) return env;
  const detected = installedAgents(env).flatMap((agent) => [
    [`BAKERY_${agent.prefix}_HARNESS`, "1"],
    [`BAKERY_${agent.prefix}_HARNESS_REPOSITORY`, workspace],
    [`BAKERY_${agent.prefix}_HARNESS_EXECUTABLE`, agent.program],
  ]);
  const merged = { ...env };
  for (const [name, value] of detected) merged[name] ??= value;
  return merged;
}

function readCodingHarness(
  configuredEnv: Record<string, string | undefined>,
): {
  codingHarness?: CodingHarnessConfig;
  codingHarnesses: readonly CodingHarnessConfig[];
  codexHarness?: HarnessSettings;
} {
  const env = withInstalledAgents(configuredEnv);
  const enabled = enabledHarnessPrefixes(env);
  rejectUnenabledHarnessRepositories(env);
  const codingHarnesses = enabled.map((prefix) => ({
    name: harnessName(prefix),
    ...readHarnessSettings(env, prefix),
  }));
  const codex = codingHarnesses.find((harness) => harness.name === "codex");
  return {
    codingHarnesses,
    ...(codingHarnesses[0] ? { codingHarness: codingHarnesses[0] } : {}),
    ...(codex
      ? {
        codexHarness: {
          executable: codex.executable,
          timeLimitMs: codex.timeLimitMs,
          repository: codex.repository,
          ...(codex.model === undefined ? {} : { model: codex.model }),
          ...(codex.effort === undefined ? {} : { effort: codex.effort }),
        },
      }
      : {}),
  };
}

function enablesHarness(
  codingHarnesses: readonly CodingHarnessConfig[],
  name: string,
): boolean {
  return codingHarnesses.some((harness) => harness.name === name);
}

/**
 * The scripted harness replaces the honest "no coding harness" fault, so it is
 * accepted only in the test environment and never in development or production.
 */
function readScriptedHarnessDir(
  env: Record<string, string | undefined>,
  environment: WorkerConfig["environment"],
): string | undefined {
  const value = env.BAKERY_WORKER_SCRIPTED_HARNESS_DIR?.trim();
  if (!value) return undefined;
  if (environment !== "test") {
    throw new Error("BAKERY_WORKER_SCRIPTED_HARNESS_DIR_TEST_ONLY");
  }
  return assertAbsolutePath(value, "BAKERY_WORKER_SCRIPTED_HARNESS_DIR");
}

function requiredText(
  env: Record<string, string | undefined>,
  name: string,
): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name}_REQUIRED`);
  return value;
}

function boundedInteger(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name}_INVALID`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name}_INVALID`);
  }
  return value;
}

function parseCapabilities(value: string): string[] {
  const capabilities = [
    ...new Set(value.split(",").map((item) => item.trim()).filter(Boolean)),
  ];
  if (
    capabilities.length === 0 || capabilities.some((item) => item.length > 100)
  ) {
    throw new Error("BAKERY_WORKER_CAPABILITIES_INVALID");
  }
  return capabilities;
}

export const WORKER_ADAPTER_CAPABILITIES = [
  "stream",
  "resume",
  "steer",
  "follow_up",
  "interrupt",
] as const;

/** Closed vocabulary; default empty means no adapter accepts steering. */
export function parseAdapterCapabilities(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  const requested = value.split(",").map((item) => item.trim()).filter(Boolean);
  const allowed: readonly string[] = WORKER_ADAPTER_CAPABILITIES;
  if (requested.some((item) => !allowed.includes(item))) {
    throw new Error("BAKERY_WORKER_ADAPTER_CAPABILITIES_INVALID");
  }
  return [...new Set(requested)];
}

function parseOutputRedactionSecrets(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("BAKERY_WORKER_OUTPUT_REDACTION_SECRETS_INVALID");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.some((secret) => typeof secret !== "string" || secret.length === 0)
  ) throw new Error("BAKERY_WORKER_OUTPUT_REDACTION_SECRETS_INVALID");
  const unique = [...new Set(parsed as string[])];
  const bytes = unique.reduce(
    (sum, secret) => sum + new TextEncoder().encode(secret).byteLength,
    0,
  );
  if (bytes > 4_096) {
    throw new Error("BAKERY_WORKER_OUTPUT_REDACTION_SECRETS_INVALID");
  }
  return unique;
}

function parseToolchains(value: string | undefined): Record<string, string> {
  if (!value?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("BAKERY_WORKER_TOOLCHAINS_INVALID");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("BAKERY_WORKER_TOOLCHAINS_INVALID");
  }
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(parsed)) {
    if (
      !key || key.length > 100 || typeof item !== "string" || item.length > 200
    ) {
      throw new Error("BAKERY_WORKER_TOOLCHAINS_INVALID");
    }
    result[key] = item;
  }
  return result;
}

function readServerUrl(
  value: string,
  environment: WorkerConfig["environment"],
): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("BAKERY_SERVER_URL_INVALID");
  }
  if (
    !["http:", "https:"].includes(url.protocol) || url.username ||
    url.password || url.search || url.hash || !url.hostname
  ) throw new Error("BAKERY_SERVER_URL_INVALID");
  if (environment === "production" && url.protocol !== "https:") {
    throw new Error("BAKERY_SERVER_URL_INVALID");
  }
  if (url.protocol === "http:" && environment !== "production") {
    const loopback = url.hostname === "localhost" || url.hostname === "[::1]" ||
      /^127(?:\.[0-9]{1,3}){3}$/.test(url.hostname);
    const composeService = url.origin === "http://server:8000" &&
      url.pathname === "/";
    if (!loopback && !composeService) {
      throw new Error("BAKERY_SERVER_URL_INVALID");
    }
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function defaultStateDir(env: Record<string, string | undefined>): string {
  const home = env.HOME?.trim();
  if (!home || !home.startsWith("/")) throw new Error("HOME_REQUIRED");
  return `${home}/.local/state/bakery-worker`;
}
function enrollmentInputPath(
  env: Record<string, string | undefined>,
): { path: string; fromDescriptor: boolean } | undefined {
  const legacy = env.BAKERY_WORKER_ENROLLMENT_TOKEN?.trim();
  if (legacy) throw new Error("BAKERY_WORKER_ENROLLMENT_TOKEN_ENV_UNSUPPORTED");

  const file = env.BAKERY_WORKER_ENROLLMENT_TOKEN_FILE?.trim();
  const fd = env.BAKERY_WORKER_ENROLLMENT_TOKEN_FD?.trim();
  if (file && fd) {
    throw new Error("BAKERY_WORKER_ENROLLMENT_TOKEN_INPUT_CONFLICT");
  }
  if (!file && !fd) return undefined;

  if (file) {
    return {
      path: assertAbsolutePath(file, "BAKERY_WORKER_ENROLLMENT_TOKEN_FILE"),
      fromDescriptor: false,
    };
  }
  if (!/^\d+$/.test(fd!)) {
    throw new Error("BAKERY_WORKER_ENROLLMENT_TOKEN_FD_INVALID");
  }
  const descriptor = Number(fd);
  if (!Number.isSafeInteger(descriptor) || descriptor < 0) {
    throw new Error("BAKERY_WORKER_ENROLLMENT_TOKEN_FD_INVALID");
  }
  return {
    path: process.platform === "linux"
      ? `/proc/self/fd/${descriptor}`
      : `/dev/fd/${descriptor}`,
    fromDescriptor: true,
  };
}

export function readWorkerEnrollmentToken(input: {
  path: string;
  fromDescriptor?: boolean;
}): string {
  try {
    const info = statSync(input.path);
    if (
      (!input.fromDescriptor && !info.isFile()) ||
      (info.mode & 0o077) !== 0
    ) {
      throw new Error("protected input");
    }
    const token = readFileSync(input.path, "utf8").trim();
    if (!token || /[\r\n]/.test(token)) {
      throw new Error("empty or multiline input");
    }
    return token;
  } catch {
    throw new Error("BAKERY_WORKER_ENROLLMENT_TOKEN_INPUT_INVALID");
  }
}

export const WORKER_RUNTIME_ENVIRONMENT_NAMES = [
  ...SENTRY_WORKER_ENVIRONMENT_NAMES,
  "HOME",
  "PATH",
  "DENO_DIR",
  "PI_CODING_AGENT_DIR",
  "CODEX_HOME",
  "TMPDIR",
  "BAKERY_ENV",
  "BAKERY_WORKER_RELEASE_ROOT",
  "BAKERY_WORKER_RELEASE_SOURCE_DIR",
  "BAKERY_SERVER_URL",
  "BAKERY_VERSION",
  "BAKERY_WORKER_CHECKOUT_COMMIT",
  "BAKERY_WORKER_STARTUP_MARKER",
  "BAKERY_WORKER_NATIVE_SMOKE",
  "BAKERY_WORKER_NATIVE_OUTPUT_FIXTURE",
  "BAKERY_WORKER_CGROUP_ROOT",
  "BAKERY_WORKER_ENROLLMENT_TOKEN_FILE",
  "BAKERY_WORKER_ENROLLMENT_TOKEN_FD",
  "BAKERY_WORKER_STATE_DIR",
  "BAKERY_WORKER_AUTO_UPDATE",
  "BAKERY_WORKER_BUILD_TRUST",
  "BAKERY_WORKER_START",
  "BAKERY_WORKER_AGENT_WORKSPACE",
  "BAKERY_WORKER_NAME",
  "BAKERY_WORKER_CAPABILITIES",
  "BAKERY_WORKER_ADAPTER_CAPABILITIES",
  "BAKERY_WORKER_TOOLCHAINS",
  "BAKERY_WORKER_ANDROID_SDK",
  "BAKERY_WORKER_ANDROID_AVD",
  "BAKERY_WORKER_SLOTS",
  "BAKERY_WORKER_HEARTBEAT_MS",
  "BAKERY_WORKER_CLAIM_BACKOFF_MS",
  "BAKERY_WORKER_CLAIM_BACKOFF_MAX_MS",
  "BAKERY_WORKER_REQUEST_TIMEOUT_MS",
  "BAKERY_WORKER_DRAIN_MS",
  "BAKERY_WORKER_SPOOL_RECORDS",
  "BAKERY_WORKER_SPOOL_BYTES",
  "BAKERY_WORKER_OUTPUT_REDACTION_SECRETS",
  "BAKERY_WORKER_MCP_STDIO_ALLOWLIST",
  "BAKERY_WORKER_MCP_STDIO_PROGRAMS",
  "BAKERY_NODE",
  "BAKERY_WORKER_LAUNCH_ID",
  "BAKERY_WORKER_EGRESS_ALLOW",
  "BAKERY_WORKER_BWRAP",
  "BAKERY_WORKER_GATEWAY_NONCE",
  "BAKERY_WORKER_SCRIPTED_HARNESS_DIR",
  "BAKERY_CLAUDE_AUTH_SOURCE_DIR",
  "BAKERY_CODEX_AUTH_SOURCE_DIR",
  "BAKERY_CLAUDE_COORDINATOR_TIME_LIMIT_MS",
  "BAKERY_CLAUDE_COORDINATOR_EFFORT",
  ...CODING_HARNESS_ENVIRONMENT_NAMES,
] as const;

export type WorkerLaunchPermissions = {
  read: readonly string[];
  write: readonly string[];
  net: readonly string[];
  run: readonly string[];
  sys: readonly string[];
  egress: readonly string[];
};

/**
 * Launch run grants. Base set is Deno, bwrap, ldd, kill and df (the free-disk
 * machine check); setsid, git and the harness executable are granted only when
 * a coding harness is configured.
 */
export function workerRunExecutables(
  denoPath: string,
  ...harnessExecutables: string[]
): readonly string[] {
  return [
    denoPath,
    "/usr/bin/bwrap",
    "/usr/bin/ldd",
    "/usr/bin/kill",
    "/usr/bin/flock",
    DF_EXECUTABLE,
    ...(harnessExecutables.length > 0
      ? [...new Set(["/usr/bin/setsid", GIT_EXECUTABLE, ...harnessExecutables])]
      : []),
  ];
}

export function workerRuntimeReadPaths(
  denoPath: string,
  options: { codingHarness?: boolean } = {},
): readonly string[] {
  return [
    denoPath,
    "/bin/sh",
    "/usr/bin/bash",
    // Deno checks symlink targets too: /bin/sh -> dash and /usr/bin/true ->
    // gnutrue on Debian/Ubuntu runners.
    "/usr/bin/dash",
    "/usr/bin/gnutrue",
    GIT_EXECUTABLE,
    "/usr/bin/bwrap",
    "/usr/bin/node",
    "/usr/bin/true",
    "/usr/bin/ldd",
    "/usr/bin/kill",
    DF_EXECUTABLE,
    ...(options.codingHarness ? ["/usr/bin/setsid"] : []),
    // ldd reports the loader and libraries by their merged-usr symlink
    // paths; Deno checks the path as given, so grant those spellings too.
    "/lib",
    "/lib64",
    "/usr/lib",
    "/usr/lib64",
  ];
}

export function nodePackageToolReadPaths(
  nodePath: string,
): readonly string[] {
  const bin = dirname(nodePath);
  const modules = join(dirname(bin), "lib", "node_modules");
  return [
    ...["npm", "npx", "corepack"].map((name) => join(bin, name)),
    ...["npm", "corepack"].map((name) => join(modules, name)),
  ];
}

function pathUnder(root: string, suffix: string): string {
  const normalizedRoot = root.trim().replace(/\/+$/, "");
  if (!normalizedRoot.startsWith("/") || normalizedRoot.includes("/../")) {
    throw new Error("WORKER_LAUNCH_ROOT_INVALID");
  }
  return `${normalizedRoot}/${suffix}`;
}

function launchPath(value: string, field: string): string {
  const path = assertAbsolutePath(value, field);
  if (path.includes(",") || /[\r\n]/.test(path)) {
    throw new Error(`${field}_INVALID`);
  }
  return path;
}

function piAgentSourcePath(
  env: Record<string, string | undefined>,
  codingHarnesses: readonly CodingHarnessConfig[],
): string | undefined {
  if (!enablesHarness(codingHarnesses, "pi")) return undefined;
  const configured = env.PI_CODING_AGENT_DIR?.trim();
  if (configured) return launchPath(configured, "PI_CODING_AGENT_DIR");
  const home = env.HOME?.trim();
  if (!home) throw new Error("HOME_REQUIRED_FOR_PI_HARNESS");
  return launchPath(join(home, ".pi", "agent"), "HOME/.pi/agent");
}

function claudeAuthSourcePath(
  env: Record<string, string | undefined>,
  codingHarnesses: readonly CodingHarnessConfig[],
): string | undefined {
  if (!enablesHarness(codingHarnesses, "claude")) return undefined;
  const configured = env.BAKERY_CLAUDE_AUTH_SOURCE_DIR?.trim();
  if (configured) {
    return launchPath(configured, "BAKERY_CLAUDE_AUTH_SOURCE_DIR");
  }
  const home = env.HOME?.trim();
  if (!home) throw new Error("HOME_REQUIRED_FOR_CLAUDE_HARNESS");
  return launchPath(join(home, ".claude"), "HOME/.claude");
}

function codexAuthSourcePath(
  env: Record<string, string | undefined>,
  codingHarnesses: readonly CodingHarnessConfig[],
): string | undefined {
  if (!enablesHarness(codingHarnesses, "codex")) return undefined;
  const configured = env.BAKERY_CODEX_AUTH_SOURCE_DIR?.trim();
  if (configured) {
    return launchPath(configured, "BAKERY_CODEX_AUTH_SOURCE_DIR");
  }
  const codexHome = env.CODEX_HOME?.trim();
  if (codexHome) return launchPath(codexHome, "CODEX_HOME");
  const home = env.HOME?.trim();
  if (!home) throw new Error("HOME_REQUIRED_FOR_CODEX_HARNESS");
  return launchPath(join(home, ".codex"), "HOME/.codex");
}

function assertCgroupRoot(value: string, field: string): string {
  const path = launchPath(value, field);
  const relative = path.startsWith("/sys/fs/cgroup/")
    ? path.slice("/sys/fs/cgroup/".length)
    : "";
  if (
    !relative ||
    path.endsWith("/") ||
    relative.split("/").some((segment) =>
      segment === "" || segment === "." || segment === ".."
    )
  ) {
    throw new Error(`${field}_INVALID`);
  }
  return path;
}

const TOOL_GATEWAY_LISTEN_GRANT = "127.0.0.1:0";

const ANTHROPIC_API_HOSTS = [
  "api.anthropic.com:443",
  "console.anthropic.com:443",
  "platform.claude.com:443",
] as const;
const OPENAI_API_HOSTS = [
  "api.openai.com:443",
  "auth.openai.com:443",
  "chatgpt.com:443",
] as const;
const GOOGLE_API_HOSTS = ["generativelanguage.googleapis.com:443"] as const;

const HARNESS_EGRESS_HOSTS: Readonly<Record<string, readonly string[]>> = {
  claude: ANTHROPIC_API_HOSTS,
  codex: OPENAI_API_HOSTS,
  pi: [...ANTHROPIC_API_HOSTS, ...OPENAI_API_HOSTS, ...GOOGLE_API_HOSTS],
};

function harnessEgressHosts(
  codingHarnesses: readonly CodingHarnessConfig[],
): string[] {
  return codingHarnesses.flatMap((harness) =>
    HARNESS_EGRESS_HOSTS[harness.name] ?? []
  );
}

export const SELF_UPDATE_CANDIDATE = "candidate/bakery-worker";
export const SELF_UPDATE_WRITABLE = ["staging", "candidate"] as const;

export function selfUpdateRoot(
  env: Record<string, string | undefined>,
): string | undefined {
  if (process.platform !== "linux") return undefined;
  if (env.BAKERY_WORKER_AUTO_UPDATE?.trim() === "off") return undefined;
  if (!env.BAKERY_WORKER_START?.trim()) return undefined;
  const explicit = env.BAKERY_WORKER_STATE_DIR?.trim();
  if (!explicit) return undefined;
  const stateDir = launchPath(explicit, "BAKERY_WORKER_STATE_DIR");
  const root = dirname(stateDir);
  return stateDir.endsWith("/state") && root !== "/" ? root : undefined;
}

const SELF_UPDATE_SYSTEM_FILES = [
  "BAKERY_WORKER_START",
  "BAKERY_WORKER_BUILD_TRUST",
] as const;

function selfUpdateReadPaths(
  env: Record<string, string | undefined>,
  updateRoot: string | undefined,
): string[] {
  if (!updateRoot) return [];
  return [
    updateRoot,
    ...SELF_UPDATE_SYSTEM_FILES.flatMap((name) => {
      const value = env[name]?.trim();
      return value ? [launchPath(value, name)] : [];
    }),
  ];
}

function launchStateDir(env: Record<string, string | undefined>): string {
  return launchPath(
    env.BAKERY_WORKER_STATE_DIR?.trim() || defaultStateDir(env),
    "BAKERY_WORKER_STATE_DIR",
  );
}

export function readStdioProgramInstall(
  env: Record<string, string | undefined>,
): { programs: string[]; allowlist: string[]; workDir: string } {
  return {
    programs: (env.BAKERY_WORKER_MCP_STDIO_PROGRAMS ?? "").split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "")
      .map((entry) => launchPath(entry, "BAKERY_WORKER_MCP_STDIO_PROGRAMS")),
    allowlist: parseStdioAllowlist(env.BAKERY_WORKER_MCP_STDIO_ALLOWLIST),
    workDir: stdioWorkDir(launchStateDir(env)),
  };
}

export function readWorkerLaunchPermissions(
  env: Record<string, string | undefined>,
  root: string,
): WorkerLaunchPermissions {
  const environmentValue = env.BAKERY_ENV?.trim() || "development";
  if (!Object.hasOwn(WORKER_ENVIRONMENTS, environmentValue)) {
    throw new Error("ENVIRONMENT_INVALID");
  }
  const environment = environmentValue as WorkerConfig["environment"];
  const serverUrl = readServerUrl(
    requiredText(env, "BAKERY_SERVER_URL"),
    environment,
  );
  const stateDir = launchStateDir(env);
  const stdio = readStdioProgramInstall(env);
  const nativeCgroupRoot = env.BAKERY_WORKER_CGROUP_ROOT?.trim()
    ? assertCgroupRoot(
      env.BAKERY_WORKER_CGROUP_ROOT,
      "BAKERY_WORKER_CGROUP_ROOT",
    )
    : undefined;
  const tokenInput = enrollmentInputPath(env);
  const scriptedHarnessDir = readScriptedHarnessDir(env, environment);
  const codingHarnesses = readCodingHarness(env).codingHarnesses;
  const claudeAuthSource = claudeAuthSourcePath(env, codingHarnesses);
  const piAgentSource = piAgentSourcePath(env, codingHarnesses);
  const codexAuthSource = codexAuthSourcePath(env, codingHarnesses);
  const harnessRepositories = codingHarnesses.map((harness) =>
    launchPath(
      harness.repository,
      `BAKERY_${
        harness.name.toUpperCase().replaceAll("-", "_")
      }_HARNESS_REPOSITORY`,
    )
  );
  const android = process.platform === "linux"
    ? androidLaunchGrants(env)
    : { read: [], run: [], net: [] };
  const signInPrograms = process.platform === "linux" &&
      enablesHarness(codingHarnesses, "claude")
    ? [SCRIPT_EXECUTABLE]
    : [];
  const readPaths = new Set([
    ...signInPrograms,
    ...android.read,
    pathUnder(root, "apps/worker"),
    pathUnder(root, "packages/config"),
    pathUnder(root, "packages/contracts"),
    pathUnder(root, "packages/cli"),
    pathUnder(root, "packages/worker-bootstrap"),
    pathUnder(root, "docs/technical-design/api-catalog.json"),
    pathUnder(root, "node_modules"),
    ...(codingHarnesses.length > 0
      ? [pathUnder(root, "infra/exec-boundary")]
      : []),
    ...workerRuntimeReadPaths(process.execPath, {
      codingHarness: codingHarnesses.length > 0,
    }),
    ...nodePackageToolReadPaths(process.execPath),
    stateDir,
    ...harnessRepositories,
    ...stdio.programs,
    ...autodetectableAgents(env).flatMap((agent) =>
      programCandidates(env.PATH, agent.program)
    ),
    ...((autodetectableAgents(env).some((agent) => agent.prefix === "CODEX") ||
        env.BAKERY_CODEX_HARNESS?.trim() === "1")
      ? codexExecutableCandidates(env).filter(isRunnableFile).flatMap(
        codexRuntimeReadPaths,
      )
      : []),
    ...(claudeAuthSource ? [claudeAuthSource] : []),
    ...(piAgentSource ? [piAgentSource] : []),
    ...(codexAuthSource ? [codexAuthSource] : []),
    ...(tokenInput
      ? [launchPath(tokenInput.path, "BAKERY_WORKER_ENROLLMENT_TOKEN_FILE")]
      : []),
    ...(nativeCgroupRoot ? [nativeCgroupRoot] : []),
    ...(scriptedHarnessDir
      ? [launchPath(scriptedHarnessDir, "BAKERY_WORKER_SCRIPTED_HARNESS_DIR")]
      : []),
  ]);
  const url = new URL(serverUrl);
  const hostname = url.hostname.includes(":") &&
      !url.hostname.startsWith("[")
    ? `[${url.hostname}]`
    : url.hostname;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const sentry = readSentryConfig(env, "worker", environment);
  const ingestUrl = sentry.enabled ? new URL(sentry.dsn) : undefined;
  const egress = [
    ...new Set([
      `${hostname}:${port}`,
      ...(ingestUrl
        ? [`${ingestUrl.hostname}:${ingestUrl.port || "443"}`]
        : []),
      ...harnessEgressHosts(codingHarnesses),
      ...(codingHarnesses.length > 0 ? [EGRESS_GATEWAY_KEY] : []),
      ...parseEgressList(env.BAKERY_WORKER_EGRESS_ALLOW).map(endpointKey),
    ]),
  ];
  const updateRoot = selfUpdateRoot(env);
  const chosenBwrap = env.BAKERY_WORKER_BWRAP?.trim()
    ? launchPath(env.BAKERY_WORKER_BWRAP.trim(), "BAKERY_WORKER_BWRAP")
    : undefined;
  return {
    read: [
      ...readPaths,
      ...selfUpdateReadPaths(env, updateRoot),
      ...(chosenBwrap ? [chosenBwrap] : []),
    ],
    write: [
      stateDir,
      ...(updateRoot
        ? SELF_UPDATE_WRITABLE.map((name) => `${updateRoot}/${name}`)
        : []),
      ...harnessRepositories,
      ...(claudeAuthSource ? [claudeAuthSource] : []),
      ...(nativeCgroupRoot ? [nativeCgroupRoot] : []),
      ...(scriptedHarnessDir
        ? [launchPath(scriptedHarnessDir, "BAKERY_WORKER_SCRIPTED_HARNESS_DIR")]
        : []),
    ],
    net: [
      ...egress.slice(0, 1),
      ...(enablesHarness(codingHarnesses, "claude") ||
          android.net.length > 0
        ? [TOOL_GATEWAY_LISTEN_GRANT]
        : []),
      ...egress.slice(1),
    ],
    run: [
      ...workerRunExecutables(
        process.execPath,
        ...codingHarnesses.map((harness) => harness.executable),
      ),
      ...signInPrograms,
      ...(chosenBwrap ? [chosenBwrap] : []),
      ...android.run,
      ...stdio.allowlist.map((digest) =>
        stdioInstalledCopy(stdio.workDir, digest)
      ),
      ...(updateRoot ? [`${updateRoot}/${SELF_UPDATE_CANDIDATE}`] : []),
    ],
    sys: ["uid"],
    egress,
  };
}

// Smoke hooks are read separately by main only when their permission is granted.
const WORKER_ENVIRONMENT_NAMES = WORKER_RUNTIME_ENVIRONMENT_NAMES.filter(
  (name) =>
    name !== "BAKERY_WORKER_STARTUP_MARKER" &&
    name !== "BAKERY_WORKER_NATIVE_SMOKE" &&
    name !== "BAKERY_WORKER_NATIVE_OUTPUT_FIXTURE",
);

function normalizedArchitecture(): string {
  return process.arch;
}

export function readWorkerEnvironment(): Record<
  string,
  string | undefined
> {
  const environment: Record<string, string | undefined> = {};
  for (const name of WORKER_ENVIRONMENT_NAMES) {
    environment[name] = process.env[name];
  }
  return environment;
}

/** Both release paths, or neither; one without the other is a config error. */
export function readMaintenanceRelease(
  env: Record<string, string | undefined>,
): { root: string; sourceDir: string } | undefined {
  const root = env.BAKERY_WORKER_RELEASE_ROOT?.trim();
  const sourceDir = env.BAKERY_WORKER_RELEASE_SOURCE_DIR?.trim();
  if (!root && !sourceDir) return undefined;
  if (!root) throw new Error("BAKERY_WORKER_RELEASE_ROOT_REQUIRED");
  if (!sourceDir) throw new Error("BAKERY_WORKER_RELEASE_SOURCE_DIR_REQUIRED");
  return {
    root: assertAbsolutePath(root, "BAKERY_WORKER_RELEASE_ROOT"),
    sourceDir: assertAbsolutePath(
      sourceDir,
      "BAKERY_WORKER_RELEASE_SOURCE_DIR",
    ),
  };
}

export function readWorkerVersion(
  env: Record<string, string | undefined>,
): string {
  const declared = env.BAKERY_VERSION?.trim();
  if (declared && declared !== DEVELOPMENT_WORKER_VERSION) return declared;
  const commit = env.BAKERY_WORKER_CHECKOUT_COMMIT?.trim().toLowerCase();
  if (!commit) return DEVELOPMENT_WORKER_VERSION;
  if (!isFullCommit(commit)) {
    throw new Error("BAKERY_WORKER_CHECKOUT_COMMIT_INVALID");
  }
  return workerBuildVersionOf(commit);
}

export function readWorkerConfig(
  env: Record<string, string | undefined> = readWorkerEnvironment(),
): WorkerConfig {
  const environmentValue = env.BAKERY_ENV?.trim() || "development";
  if (!Object.hasOwn(WORKER_ENVIRONMENTS, environmentValue)) {
    throw new Error("ENVIRONMENT_INVALID");
  }
  const environment = environmentValue as WorkerConfig["environment"];
  const serverUrl = readServerUrl(
    requiredText(env, "BAKERY_SERVER_URL"),
    environment,
  );
  const os = process.platform === "darwin"
    ? "macos"
    : process.platform === "linux"
    ? "linux"
    : null;
  if (!os) throw new Error("WORKER_PLATFORM_UNSUPPORTED");
  const stateDir = assertAbsolutePath(
    env.BAKERY_WORKER_STATE_DIR?.trim() || defaultStateDir(env),
    "BAKERY_WORKER_STATE_DIR",
  );
  const slots = boundedInteger(env, "BAKERY_WORKER_SLOTS", 1, 1, 100);
  const heartbeatIntervalMs = boundedInteger(
    env,
    "BAKERY_WORKER_HEARTBEAT_MS",
    15_000,
    100,
    MAX_HEARTBEAT_INTERVAL_MS,
  );
  const claimBackoffBaseMs = boundedInteger(
    env,
    "BAKERY_WORKER_CLAIM_BACKOFF_MS",
    1_000,
    100,
    60_000,
  );
  const claimBackoffMaxMs = boundedInteger(
    env,
    "BAKERY_WORKER_CLAIM_BACKOFF_MAX_MS",
    15_000,
    claimBackoffBaseMs,
    300_000,
  );
  const requestTimeoutMs = boundedInteger(
    env,
    "BAKERY_WORKER_REQUEST_TIMEOUT_MS",
    10_000,
    100,
    120_000,
  );
  const drainTimeoutMs = boundedInteger(
    env,
    "BAKERY_WORKER_DRAIN_MS",
    5_000,
    100,
    120_000,
  );
  const terminationGraceMs = drainTimeoutMs;
  const spoolMaxRecords = boundedInteger(
    env,
    "BAKERY_WORKER_SPOOL_RECORDS",
    1_000,
    WORKER_SPOOL_MIN_RECORDS,
    100_000,
  );
  const spoolMaxBytes = boundedInteger(
    env,
    "BAKERY_WORKER_SPOOL_BYTES",
    1_048_576,
    WORKER_SPOOL_MIN_BYTES,
    64 * 1024 * 1024,
  );

  const capabilities = parseCapabilities(
    requiredText(env, "BAKERY_WORKER_CAPABILITIES"),
  );
  const enrollmentInput = enrollmentInputPath(env);
  const shutdownReceiptLaunchId = env.BAKERY_WORKER_LAUNCH_ID?.trim();
  if (
    shutdownReceiptLaunchId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(shutdownReceiptLaunchId)
  ) throw new Error("BAKERY_WORKER_LAUNCH_ID_INVALID");
  const scriptedHarnessDir = readScriptedHarnessDir(env, environment);
  const harnessConfiguration = readCodingHarness(env);
  const { codingHarnesses } = harnessConfiguration;
  const claudeAuthSourceDir = claudeAuthSourcePath(env, codingHarnesses);
  const codexAuthSourceDir = codexAuthSourcePath(env, codingHarnesses);
  if (
    enablesHarness(codingHarnesses, "claude") &&
    !capabilities.includes(TOOL_GATEWAY_CAPABILITY)
  ) capabilities.push(TOOL_GATEWAY_CAPABILITY);
  for (const harness of codingHarnesses) {
    const jobHarness = jobHarnessOf(harness.name);
    if (jobHarness === undefined) continue;
    const advertised = harnessCapability(jobHarness);
    if (!capabilities.includes(advertised)) capabilities.push(advertised);
  }
  const toolchainVersions = parseToolchains(env.BAKERY_WORKER_TOOLCHAINS);
  const androidEmulator = os === "linux"
    ? probeAndroidEmulator(env)
    : undefined;
  if (androidEmulator) {
    toolchainVersions[ANDROID_EMULATOR_TOOLCHAIN] = androidEmulator.state;
    if (
      androidEmulator.state === "ready" &&
      !capabilities.includes(ANDROID_EMULATOR_CAPABILITY)
    ) capabilities.push(ANDROID_EMULATOR_CAPABILITY);
  }
  const coordinatorEffort = env.BAKERY_CLAUDE_COORDINATOR_EFFORT?.trim();
  if (coordinatorEffort && !/^[a-z]{1,20}$/.test(coordinatorEffort)) {
    throw new Error("BAKERY_CLAUDE_COORDINATOR_EFFORT_INVALID");
  }
  const coordinatorTimeLimitMs = env.BAKERY_CLAUDE_COORDINATOR_TIME_LIMIT_MS
      ?.trim()
    ? boundedInteger(
      env,
      "BAKERY_CLAUDE_COORDINATOR_TIME_LIMIT_MS",
      180_000,
      1_000,
      3_600_000,
    )
    : undefined;
  const maintenanceRelease = readMaintenanceRelease(env);
  const installation = agentInstallation(env);
  return {
    ...(maintenanceRelease ? { maintenanceRelease } : {}),
    ...(installation ? { agentInstallation: installation } : {}),
    sentry: readSentryConfig(env, "worker", environment),
    environment,
    serverUrl,
    version: readWorkerVersion(env),
    name: env.BAKERY_WORKER_NAME?.trim() || "bakery-worker",
    os,
    architecture: normalizedArchitecture(),
    capabilities,
    adapterCapabilities: parseAdapterCapabilities(
      env.BAKERY_WORKER_ADAPTER_CAPABILITIES,
    ),
    toolchainVersions,
    ...(androidEmulator ? { androidEmulator } : {}),
    slots,
    ...(enrollmentInput
      ? {
        enrollmentTokenPath: enrollmentInput.path,
        enrollmentTokenFromDescriptor: enrollmentInput.fromDescriptor,
      }
      : {}),
    ...(env.BAKERY_WORKER_CGROUP_ROOT
      ? {
        nativeCgroupRoot: assertCgroupRoot(
          env.BAKERY_WORKER_CGROUP_ROOT,
          "BAKERY_WORKER_CGROUP_ROOT",
        ),
      }
      : {}),
    stateDir,
    registrationPath: `${stateDir}/registration.json`,
    spoolPath: `${stateDir}/spool.json`,
    heartbeatIntervalMs,
    claimBackoffBaseMs,
    claimBackoffMaxMs,
    requestTimeoutMs,
    drainTimeoutMs,
    terminationGraceMs,
    spoolMaxRecords,
    spoolMaxBytes,
    outputRedactionSecrets: parseOutputRedactionSecrets(
      env.BAKERY_WORKER_OUTPUT_REDACTION_SECRETS,
    ),
    mcpStdioAllowlist: parseStdioAllowlist(
      env.BAKERY_WORKER_MCP_STDIO_ALLOWLIST,
    ),
    mcpStdioWorkDir: stdioWorkDir(stateDir),
    ...(shutdownReceiptLaunchId ? { shutdownReceiptLaunchId } : {}),
    ...(scriptedHarnessDir ? { scriptedHarnessDir } : {}),
    ...(harnessConfiguration.codingHarness
      ? {
        codingHarness: harnessConfiguration.codingHarness,
        codingHarnesses,
      }
      : {}),
    ...(env.BAKERY_WORKER_BWRAP?.trim()
      ? {
        checkBwrap: assertAbsolutePath(
          env.BAKERY_WORKER_BWRAP.trim(),
          "BAKERY_WORKER_BWRAP",
        ),
      }
      : {}),
    ...(claudeAuthSourceDir ? { claudeAuthSourceDir } : {}),
    ...(codexAuthSourceDir ? { codexAuthSourceDir } : {}),
    ...(coordinatorTimeLimitMs === undefined
      ? {}
      : { claudeCoordinatorTimeLimitMs: coordinatorTimeLimitMs }),
    ...(coordinatorEffort
      ? { claudeCoordinatorEffort: coordinatorEffort }
      : {}),
    ...(harnessConfiguration.codexHarness
      ? { codexHarness: harnessConfiguration.codexHarness }
      : {}),
  };
}
