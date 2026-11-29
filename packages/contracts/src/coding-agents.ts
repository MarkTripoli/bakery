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
