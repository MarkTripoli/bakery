const ERROR_PREFIX = "ERROR: ";
const MAX_PENDING_CHARS = 16_384;
const USAGE_LIMIT = /^You(?:'|’)ve hit your usage limit\b/;
const RETRY_AT =
  /\btry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\b/i;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export type CodexUsageLimit = { readonly resetsAt: number | null };

function statedReset(message: string, now: Date): number | null {
  const stated = RETRY_AT.exec(message);
  if (!stated) return null;
  const [, monthName, day, year, hour, minute, half] = stated;
  const month = monthName === undefined
    ? now.getMonth()
    : MONTHS.indexOf(monthName);
  if (month < 0 || Number(hour) > 12 || Number(minute) > 59) return null;
  const reset = new Date(
    year === undefined ? now.getFullYear() : Number(year),
    month,
    day === undefined ? now.getDate() : Number(day),
    (Number(hour) % 12) + (half!.toUpperCase() === "PM" ? 12 : 0),
    Number(minute),
  );
  return Math.floor(reset.getTime() / 1000);
}

export function codexUsageLimit(
  message: unknown,
  now = new Date(),
): CodexUsageLimit | undefined {
  return typeof message === "string" && USAGE_LIMIT.test(message)
    ? { resetsAt: statedReset(message, now) }
    : undefined;
}

export function codexRecordError(record: Record<string, unknown>): unknown {
  if (record.type === "error") return record.message;
  if (record.type !== "turn.failed") return undefined;
  return (record.error as { message?: unknown } | null | undefined)?.message;
}

export function createCodexErrorLineReader(): {
  feed(chunk: Uint8Array): void;
  last(): string | undefined;
} {
  const decoder = new TextDecoder();
  let pending = "";
  let last: string | undefined;
  const read = (line: string) => {
    if (line.startsWith(ERROR_PREFIX)) {
      last = line.slice(ERROR_PREFIX.length).trimEnd();
    }
  };
  return {
    feed(chunk) {
      const lines = (pending + decoder.decode(chunk, { stream: true }))
        .split("\n");
      pending = lines.pop()!.slice(0, MAX_PENDING_CHARS);
      lines.forEach(read);
    },
    last() {
      read(pending);
      return last;
    },
  };
}
