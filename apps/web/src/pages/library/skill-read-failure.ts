import { isUuid } from "@bakery/contracts/contracts";
import { failureStatus } from "../../app/async-state.ts";

const SKILL_NOT_FOUND_STATUSES: readonly number[] = [400, 404, 422];

export function skillLinkWellFormed(skillId: string): boolean {
  return isUuid(skillId);
}

export function skillReadNotFound(skillId: string, error: unknown): boolean {
  if (!skillLinkWellFormed(skillId)) return true;
  const status = failureStatus(error);
  return status !== null && SKILL_NOT_FOUND_STATUSES.includes(status);
}
