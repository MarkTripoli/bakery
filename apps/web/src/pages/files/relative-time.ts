import { formatDate, type SupportedLocale } from "@bakery/i18n";

const WEEK_SECONDS = 604800;

export function relativeTime(
  value: string,
  locale: SupportedLocale,
  now: number,
  timeZone: string,
): string {
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  if (Math.abs(seconds) > WEEK_SECONDS) {
    return formatDate(new Date(value), locale, {
      dateStyle: "medium",
      timeZone,
    });
  }
  const units: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  const format = new Intl.RelativeTimeFormat(locale, {
    numeric: "auto",
    style: "short",
  });
  for (const [unit, span] of units) {
    if (Math.abs(seconds) >= span) {
      return format.format(Math.round(seconds / span), unit);
    }
  }
  return format.format(0, "minute");
}
