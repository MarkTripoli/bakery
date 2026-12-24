import { WorkerRequestError } from "./client.ts";

export const MAX_RENEWAL_DEADLINE_ATTEMPTS = 100;

export type RenewalDeadlineCounts = Map<string, number>;

export type RenewalDeadlineReport = { attemptId: string; count: number };

export function recordRenewalDeadline(
  counts: RenewalDeadlineCounts,
  attemptId: string,
  error: unknown,
): void {
  if (
    !(error instanceof WorkerRequestError) ||
    error.code !== "WORKER_REQUEST_DEADLINE"
  ) return;
  if (!counts.has(attemptId) && counts.size >= MAX_RENEWAL_DEADLINE_ATTEMPTS) {
    const oldest = counts.keys().next().value;
    if (oldest !== undefined) counts.delete(oldest);
  }
  counts.set(attemptId, (counts.get(attemptId) ?? 0) + 1);
}

export function renewalDeadlineFields(
  counts: RenewalDeadlineCounts,
): { renewalDeadlines?: RenewalDeadlineReport[] } {
  if (counts.size === 0) return {};
  return {
    renewalDeadlines: [...counts].map(([attemptId, count]) => ({
      attemptId,
      count,
    })),
  };
}

export function forgetDeliveredRenewalDeadlines(
  counts: RenewalDeadlineCounts,
  delivered: readonly RenewalDeadlineReport[],
  activeAttemptIds: ReadonlySet<string>,
): void {
  for (const { attemptId, count } of delivered) {
    if (activeAttemptIds.has(attemptId)) continue;
    if (counts.get(attemptId) === count) counts.delete(attemptId);
  }
}
