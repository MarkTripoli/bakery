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

export function supportedAgentRange(agentKey: CodingAgentKey): string {
  return `>=${MINIMUM_SUPPORTED_AGENT_VERSIONS[agentKey]}`;
}

export function agentVersionSupport(
  agentKey: CodingAgentKey,
  version: string,
): AgentSupportState {
  const actual = versionParts(version);
  const minimum = versionParts(MINIMUM_SUPPORTED_AGENT_VERSIONS[agentKey])!;
  if (actual === null) return "unsupported";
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
