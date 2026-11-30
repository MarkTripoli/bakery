export const TASK_DESCRIPTION_LIMIT = 20_000;
export const TASK_DESCRIPTION_COUNTER_FROM = 18_000;

export function formatTaskCount(locale: string, count: number): string {
  return new Intl.NumberFormat(locale).format(count);
}
