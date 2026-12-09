export type SpendLimitState = Readonly<{
  limited: boolean;
  pending: boolean;
}>;

export function spendLimitState(
  query: Readonly<{
    data: Readonly<{ enforceLimits: boolean }> | undefined;
    isError: boolean;
  }>,
): SpendLimitState {
  if (query.data !== undefined) {
    return { limited: query.data.enforceLimits, pending: false };
  }
  return query.isError
    ? { limited: true, pending: false }
    : { limited: false, pending: true };
}
