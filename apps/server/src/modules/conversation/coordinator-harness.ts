import { z } from "zod";

export const LIVE_COORDINATOR_HARNESSES = ["claude_code"] as const;

export const LiveCoordinatorHarnessSchema = z.enum(LIVE_COORDINATOR_HARNESSES)
  .describe("A harness that can answer a live coordinator turn.");

export const COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE =
  "None of your agents can answer chat. Add a Claude Code agent to answer";

export const ANSWERER_FALLBACK_INTENT = "agent_output";

export const REROUTABLE_TURN_FAILURES = [
  "coordinator_harness_unsupported",
  "coordinator_credential_unavailable",
  "coordinator_billing_unsupported",
  "coordinator_usage_limited",
] as const;

export function failureMovesToNextAgent(code: string): boolean {
  return (REROUTABLE_TURN_FAILURES as readonly string[]).includes(code);
}

export function canAnswerLiveTurn(harness: string): boolean {
  return LiveCoordinatorHarnessSchema.safeParse(harness).success;
}

export type AnsweringCandidate = Readonly<{
  agentId: string;
  versionId: string;
  name: string;
  answers: boolean;
  preferred: boolean;
}>;

export type AnsweringPick = Readonly<{
  agentId: string;
  versionId: string;
  name: string;
  insteadOf: string | null;
}>;

export function pickAnsweringAgent(
  candidates: readonly AnsweringCandidate[],
  excludedAgentIds: readonly string[] = [],
): AnsweringPick | null {
  const chosen = candidates.find((candidate) =>
    candidate.answers && !excludedAgentIds.includes(candidate.agentId)
  );
  if (chosen === undefined) return null;
  const first = candidates[0]!;
  return {
    agentId: chosen.agentId,
    versionId: chosen.versionId,
    name: chosen.name,
    insteadOf: first.preferred && first.agentId !== chosen.agentId
      ? first.name
      : null,
  };
}

export function answererFallbackNotice(
  insteadOf: string,
  answeredBy: string,
): string {
  return `${insteadOf} can't answer here, so ${answeredBy} answered.`;
}
