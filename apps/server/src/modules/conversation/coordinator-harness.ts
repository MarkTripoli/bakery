import { z } from "zod";

export const LIVE_COORDINATOR_HARNESSES = ["claude_code"] as const;

export const LiveCoordinatorHarnessSchema = z.enum(LIVE_COORDINATOR_HARNESSES)
  .describe("A harness that can answer a live coordinator turn.");

export const COORDINATOR_HARNESS_UNSUPPORTED_MESSAGE =
  "Switch this chat to Claude Code with Change below";

export function canAnswerLiveTurn(harness: string): boolean {
  return LiveCoordinatorHarnessSchema.safeParse(harness).success;
}
