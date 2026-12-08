const QUOTA_RESET = /(?:^|\s)resets_at=(\d{1,12})(?!\d)/;

export function quotaResetDetail(resetsAtSeconds: number | null): string {
  return resetsAtSeconds === null ? "" : ` resets_at=${resetsAtSeconds}`;
}

export function quotaResetTime(detail: unknown): string | undefined {
  if (typeof detail !== "string") return undefined;
  const seconds = Number(QUOTA_RESET.exec(detail)?.[1] ?? 0);
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
}
