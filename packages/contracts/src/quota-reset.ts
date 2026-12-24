const QUOTA_RESET = /(?:^|\s)resets_at=(\d{1,12})(?!\d)/;

const QUOTA_LIMIT_TYPE = /(?:^|\s)rate_limit_type=([a-z0-9_]+)/;
const ACCOUNT_WIDE_LIMIT_TYPES: ReadonlySet<string> = new Set([
  "five_hour",
  "seven_day",
  "overage",
]);

export function quotaLimitDetail(limitType: string | null | undefined): string {
  return limitType ? ` rate_limit_type=${limitType}` : "";
}

export function quotaLimitIsAccountWide(detail: unknown): boolean {
  if (typeof detail !== "string") return false;
  const limitType = QUOTA_LIMIT_TYPE.exec(detail)?.[1];
  return limitType !== undefined && ACCOUNT_WIDE_LIMIT_TYPES.has(limitType);
}

export function quotaResetDetail(resetsAtSeconds: number | null): string {
  return resetsAtSeconds === null ? "" : ` resets_at=${resetsAtSeconds}`;
}

export function quotaResetTime(detail: unknown): string | undefined {
  if (typeof detail !== "string") return undefined;
  const seconds = Number(QUOTA_RESET.exec(detail)?.[1] ?? 0);
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
}
