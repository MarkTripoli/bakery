import { StandardError } from "@bakery/contracts/http";

export const AgentAttempt = Object.freeze(
  { StartTask: "start_task", Steer: "steer" } as const,
);
export type AgentAttempt = typeof AgentAttempt[keyof typeof AgentAttempt];

export const AGENT_REFUSAL_OPERATION: Readonly<Record<AgentAttempt, string>> =
  Object.freeze({
    start_task: "runs.spawn.refused",
    steer: "runs.steer.refused",
  });

export class AgentActionRefused extends StandardError {
  readonly reason: string;
  readonly limit: number | null;
  constructor(
    refused: Readonly<{
      code: "AUTH_FORBIDDEN" | "STATE_CONFLICT";
      reason: string;
      limit: number | null;
    }>,
  ) {
    super({ code: refused.code, params: { reason: refused.reason } });
    this.reason = refused.reason;
    this.limit = refused.limit;
  }
}
