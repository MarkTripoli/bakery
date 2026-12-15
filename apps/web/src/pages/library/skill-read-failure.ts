import { failureStatus } from "../../app/async-state.ts";

const SKILL_NOT_FOUND_STATUSES: readonly number[] = [400, 404, 422];

export function skillReadNotFound(error: unknown): boolean {
  const status = failureStatus(error);
  return status !== null && SKILL_NOT_FOUND_STATUSES.includes(status);
}
