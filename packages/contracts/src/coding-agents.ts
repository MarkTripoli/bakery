import { z } from "zod";

export const CODING_AGENT_KEYS = Object.freeze(
  [
    "claude_code",
    "codex",
    "pi",
  ] as const,
);

export type CodingAgentKey = typeof CODING_AGENT_KEYS[number];

export function isCodingAgentKey(value: string): value is CodingAgentKey {
  return (CODING_AGENT_KEYS as readonly string[]).includes(value);
}

const ACP_AGENT_KEY_PATTERN = /^acp:[a-z0-9-]{1,64}$/;
const LIBRARY_AGENT_KEYS: readonly string[] = Object.freeze([
  ...CODING_AGENT_KEYS,
  "mastra",
]);

export type AcpAgentKey = `acp:${string}`;
export type AgentKey = CodingAgentKey | "mastra" | AcpAgentKey;
export type MachineAgentKey = CodingAgentKey | AcpAgentKey;

export function isAcpAgentKey(value: string): value is AcpAgentKey {
  return ACP_AGENT_KEY_PATTERN.test(value);
}

export function isAgentKey(value: string): value is AgentKey {
  return LIBRARY_AGENT_KEYS.includes(value) || isAcpAgentKey(value);
}

export function isMachineAgentKey(value: string): value is MachineAgentKey {
  return isCodingAgentKey(value) || isAcpAgentKey(value);
}

export const AgentKeySchema = z.union([
  z.enum(["pi", "claude_code", "codex", "mastra"]).describe(
    "A built-in agent: pi, claude_code or codex, or mastra for library packages.",
  ),
  z.string().regex(
    ACP_AGENT_KEY_PATTERN,
    "An ACP agent key is acp: followed by 1 to 64 lowercase letters, digits or dashes.",
  ).describe(
    "An Agent Client Protocol agent, written acp:<slug> with a slug of 1 to 64 lowercase letters, digits or dashes.",
  ),
]).describe(
  "Open agent identifier: a built-in agent name or acp:<slug> for an Agent Client Protocol agent. A value no machine offers still parses; scheduling finds no machine for it.",
);

export const RUNNABLE_AGENT_KEY_MESSAGE =
  "An ACP agent can't run jobs yet; choose pi, claude_code, codex or mastra.";

export const RunnableAgentKeySchema = AgentKeySchema.refine(
  (value) => !isAcpAgentKey(value),
  RUNNABLE_AGENT_KEY_MESSAGE,
).describe(
  "Agent a job runs under: a built-in agent name. acp:<slug> keys are part of the open identifier but are refused here until an ACP executor exists.",
);

export const CODING_AGENT_COMPONENT_KEYS: Readonly<
  Record<CodingAgentKey, string>
> = Object.freeze({
  claude_code: "harness.claude",
  codex: "harness.codex",
  pi: "harness.pi",
});

export const MINIMUM_SUPPORTED_AGENT_VERSIONS: Readonly<
  Record<CodingAgentKey, string>
> = Object.freeze({
  claude_code: "2.1.41",
  codex: "0.44.0",
  pi: "0.30.0",
});

export const AGENT_SOURCES = Object.freeze(
  [
    "builtin",
    "acp_known",
    "acp_registry",
  ] as const,
);

export type AgentSource = typeof AGENT_SOURCES[number];

export type AgentFeatures = Readonly<{
  steering: boolean | null;
  toolGateway: boolean | null;
  usage: boolean | null;
}>;

export type AcpKnownAgent = Readonly<{
  agentKey: AcpAgentKey;
  displayName: string;
  program: string;
  launchArgs: readonly string[];
  versionArgs: readonly string[];
  minimumVersion: string;
  features: AgentFeatures;
}>;

export const ACP_KNOWN_AGENTS: readonly AcpKnownAgent[] = Object.freeze([
  Object.freeze({
    agentKey: "acp:gemini",
    displayName: "Gemini CLI",
    program: "gemini",
    launchArgs: Object.freeze(["--experimental-acp"]),
    versionArgs: Object.freeze(["--version"]),
    minimumVersion: "0.2.0",
    features: Object.freeze({ steering: null, toolGateway: null, usage: null }),
  }),
  Object.freeze({
    agentKey: "acp:goose",
    displayName: "Goose",
    program: "goose",
    launchArgs: Object.freeze(["acp"]),
    versionArgs: Object.freeze(["--version"]),
    minimumVersion: "1.8.0",
    features: Object.freeze({ steering: null, toolGateway: null, usage: null }),
  }),
  Object.freeze({
    agentKey: "acp:opencode",
    displayName: "OpenCode",
    program: "opencode",
    launchArgs: Object.freeze(["acp"]),
    versionArgs: Object.freeze(["--version"]),
    minimumVersion: "0.6.0",
    features: Object.freeze({
      steering: false,
      toolGateway: null,
      usage: true,
    }),
  }),
]);

export const AGENT_RELEASE_PACKAGES: Readonly<Record<string, string>> = Object
  .freeze({
    claude_code: "@anthropic-ai/claude-code",
    codex: "@openai/codex",
    pi: "@mariozechner/pi-coding-agent",
    "acp:gemini": "@google/gemini-cli",
    "acp:opencode": "opencode-ai",
  });

export const ACP_REGISTRY_URL =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

export const ACP_REGISTRY_AGENT_LIMIT = 64;

export type AcpRegistryAgent = Readonly<{
  agentKey: AcpAgentKey;
  displayName: string;
  program: string;
  launchArgs: readonly string[];
}>;

const ACP_REGISTRY_PLATFORMS = Object.freeze([
  "linux-x86_64",
  "linux-aarch64",
  "darwin-aarch64",
  "darwin-x86_64",
]);
const ACP_PROGRAM_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACP_REGISTRY_LAUNCH_ARGS: ReadonlySet<string> = new Set([
  "acp",
  "--acp",
  "--experimental-acp",
  "--stdio",
]);
const ACP_REFUSED_PROGRAMS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "csh",
  "tcsh",
  "env",
  "node",
  "nodejs",
  "deno",
  "bun",
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "uv",
  "uvx",
  "pip",
  "pipx",
  "ruby",
  "perl",
  "php",
  "lua",
  "java",
  "sudo",
  "su",
  "xargs",
  "busybox",
  "osascript",
]);
const ACP_REFUSED_PROGRAM_PATTERN = /^(python|pypy|ruby|perl|php|lua)[0-9.]*$/;
const ACP_DISPLAY_NAME_LIMIT = 80;

function objectField(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function registryProgramAllowed(agentSlug: string, program: string): boolean {
  return ACP_PROGRAM_PATTERN.test(program) &&
    !ACP_REFUSED_PROGRAMS.has(program) &&
    !ACP_REFUSED_PROGRAM_PATTERN.test(program) &&
    (program === agentSlug || `${program}-acp` === agentSlug ||
      program === `${agentSlug}-acp`);
}

export function registryLaunchAllowed(
  agentSlug: string,
  program: string,
  launchArgs: readonly string[],
): boolean {
  return registryProgramAllowed(agentSlug, program) &&
    launchArgs.length <= 2 &&
    new Set(launchArgs).size === launchArgs.length &&
    launchArgs.every((arg) => ACP_REGISTRY_LAUNCH_ARGS.has(arg));
}

function registryLaunch(
  agentSlug: string,
  distribution: unknown,
): { program: string; launchArgs: string[] } | null {
  const binary = objectField(distribution, "binary");
  for (const platform of ACP_REGISTRY_PLATFORMS) {
    const target = objectField(binary, platform);
    const command = objectField(target, "cmd");
    const args = objectField(target, "args") ?? [];
    if (typeof command !== "string" || !Array.isArray(args)) continue;
    const program = command.replace(/^\.\//, "");
    if (!args.every((arg) => typeof arg === "string")) continue;
    if (!registryLaunchAllowed(agentSlug, program, args as string[])) continue;
    return { program, launchArgs: args as string[] };
  }
  return null;
}

function registryDisplayName(name: unknown, program: string): string {
  if (typeof name !== "string") return program;
  const trimmed = [...name].filter((character) => {
    const code = character.charCodeAt(0);
    return code > 0x1f && code !== 0x7f;
  }).join("").trim();
  return trimmed.length === 0 || trimmed.length > ACP_DISPLAY_NAME_LIMIT
    ? program
    : trimmed;
}

export function readAcpRegistryAgent(value: {
  agentKey: string;
  displayName: string;
  program: string;
  launchArgs: readonly string[];
}): AcpRegistryAgent | null {
  if (
    !isAcpAgentKey(value.agentKey) ||
    !registryLaunchAllowed(
      value.agentKey.slice("acp:".length),
      value.program,
      value.launchArgs,
    )
  ) return null;
  return Object.freeze({
    agentKey: value.agentKey,
    displayName: registryDisplayName(value.displayName, value.program),
    program: value.program,
    launchArgs: Object.freeze([...value.launchArgs]),
  });
}

export function acpRegistryAgents(registry: unknown): AcpRegistryAgent[] {
  const entries = objectField(registry, "agents");
  if (!Array.isArray(entries)) return [];
  const found = new Map<string, AcpRegistryAgent>();
  for (const entry of entries) {
    const id = objectField(entry, "id");
    if (typeof id !== "string") continue;
    const agentKey = `acp:${id}`;
    if (!isAcpAgentKey(agentKey) || found.has(agentKey)) continue;
    if (acpKnownAgent(agentKey) !== undefined) continue;
    const launch = registryLaunch(id, objectField(entry, "distribution"));
    if (launch === null) continue;
    found.set(
      agentKey,
      Object.freeze({
        agentKey,
        displayName: registryDisplayName(
          objectField(entry, "name"),
          launch.program,
        ),
        program: launch.program,
        launchArgs: Object.freeze(launch.launchArgs),
      }),
    );
  }
  return [...found.values()]
    .sort((a, b) => a.agentKey < b.agentKey ? -1 : 1)
    .slice(0, ACP_REGISTRY_AGENT_LIMIT);
}

export function acpKnownAgent(agentKey: string): AcpKnownAgent | undefined {
  return ACP_KNOWN_AGENTS.find((agent) => agent.agentKey === agentKey);
}

export function agentComponentKey(agentKey: MachineAgentKey): string {
  return isCodingAgentKey(agentKey)
    ? CODING_AGENT_COMPONENT_KEYS[agentKey]
    : `harness.${agentKey}`;
}

export function agentSourceOf(agentKey: MachineAgentKey): AgentSource {
  if (isCodingAgentKey(agentKey)) return "builtin";
  return acpKnownAgent(agentKey) === undefined ? "acp_registry" : "acp_known";
}

export const AGENT_SIGN_IN_STATES = Object.freeze(
  [
    "signed_in",
    "signed_out",
    "unknown",
  ] as const,
);

export type AgentSignInState = typeof AGENT_SIGN_IN_STATES[number];

export const AGENT_SUPPORT_STATES = Object.freeze(
  [
    "supported",
    "unsupported",
  ] as const,
);

export type AgentSupportState = typeof AGENT_SUPPORT_STATES[number];

export const AGENT_DETECTION_TRIGGERS = Object.freeze(
  [
    "start",
    "schedule",
    "refresh",
  ] as const,
);

export type AgentDetectionTrigger = typeof AGENT_DETECTION_TRIGGERS[number];

export const UNREADABLE_AGENT_VERSION = "unknown";

const AGENT_VERSION_PATTERN =
  /(?<![0-9.])(\d{1,6})\.(\d{1,6})\.(\d{1,6})(-[0-9A-Za-z.-]{1,64})?/;

export function agentVersionFrom(text: string): string | null {
  const match = AGENT_VERSION_PATTERN.exec(text);
  return match ? match[0] : null;
}

function versionParts(
  version: string,
): readonly [number, number, number] | null {
  const match = AGENT_VERSION_PATTERN.exec(version);
  if (!match || match[0] !== version) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function prerelease(version: string): boolean {
  return version.includes("-");
}

function minimumSupportedVersion(agentKey: MachineAgentKey): string | null {
  return isCodingAgentKey(agentKey)
    ? MINIMUM_SUPPORTED_AGENT_VERSIONS[agentKey]
    : acpKnownAgent(agentKey)?.minimumVersion ?? null;
}

export function supportedAgentRange(agentKey: MachineAgentKey): string | null {
  const minimum = minimumSupportedVersion(agentKey);
  return minimum === null ? null : `>=${minimum}`;
}

export function agentVersionSupport(
  agentKey: MachineAgentKey,
  version: string,
): AgentSupportState {
  const actual = versionParts(version);
  const floor = minimumSupportedVersion(agentKey);
  if (actual === null) return "unsupported";
  if (floor === null) {
    return isAcpAgentKey(agentKey) && !prerelease(version)
      ? "supported"
      : "unsupported";
  }
  const minimum = versionParts(floor);
  if (minimum === null) return "unsupported";
  for (let index = 0; index < 3; index++) {
    if (actual[index] !== minimum[index]) {
      return actual[index]! > minimum[index]! ? "supported" : "unsupported";
    }
  }
  return prerelease(version) ? "unsupported" : "supported";
}

export const CODING_AGENT_DISPLAY_NAMES: Readonly<
  Record<CodingAgentKey, string>
> = Object.freeze({
  claude_code: "Claude Code",
  codex: "Codex",
  pi: "Pi",
});

export type CodingAgentFeatures = {
  steering: boolean | null;
  toolGateway: boolean | null;
  usage: boolean | null;
};

export const CODING_AGENT_FEATURES: Readonly<
  Record<CodingAgentKey, Readonly<CodingAgentFeatures>>
> = Object.freeze({
  claude_code: Object.freeze({
    steering: null,
    toolGateway: true,
    usage: null,
  }),
  codex: Object.freeze({ steering: null, toolGateway: false, usage: null }),
  pi: Object.freeze({ steering: null, toolGateway: false, usage: null }),
});

export const WORKER_AGENT_STATUSES = Object.freeze(
  [
    "ready",
    "sign_in",
    "update_available",
    "unsupported_version",
    "not_detected",
  ] as const,
);

export type WorkerAgentStatus = typeof WORKER_AGENT_STATUSES[number];

export function readableAgentVersion(version: string | null): string | null {
  return version !== null && versionParts(version) !== null ? version : null;
}

export function agentVersionIsNewer(
  candidate: string | null,
  current: string | null,
): boolean {
  const next = candidate === null ? null : versionParts(candidate);
  const now = current === null ? null : versionParts(current);
  if (next === null || now === null) return false;
  for (let index = 0; index < 3; index++) {
    if (next[index] !== now[index]) return next[index]! > now[index]!;
  }
  return false;
}

export function workerAgentStatus(detection: {
  detected: boolean;
  support: string | null;
  signIn: string | null;
  version: string | null;
  latestVersion: string | null;
}): WorkerAgentStatus {
  if (!detection.detected) return "not_detected";
  if (detection.support !== "supported") return "unsupported_version";
  if (detection.signIn !== "signed_in") return "sign_in";
  if (agentVersionIsNewer(detection.latestVersion, detection.version)) {
    return "update_available";
  }
  return "ready";
}
