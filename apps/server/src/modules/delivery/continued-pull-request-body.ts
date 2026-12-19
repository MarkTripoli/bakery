const VERIFICATION_HEADING = "## Verification";
const NAMED_AT = /^- \[[ xX]\] .*? @ ([0-9a-f]{7,40})\b/;
const CHECKBOX = /^- \[[ xX]\] (.*)$/;

function sectionRange(
  lines: readonly string[],
): { start: number; end: number } | null {
  const heading = lines.findIndex((line) =>
    line.trim() === VERIFICATION_HEADING
  );
  if (heading === -1) return null;
  const next = lines.findIndex((line, index) =>
    index > heading && line.startsWith("## ")
  );
  return { start: heading + 1, end: next === -1 ? lines.length : next };
}

function checkKey(line: string): string | null {
  const text = CHECKBOX.exec(line.trim())?.[1];
  if (text === undefined) return null;
  const label = text.split(/[:(@]/, 1)[0]!.trim().toLowerCase();
  return label === "" ? null : label.replaceAll(/\s+/g, " ");
}

function ticksForHead(
  previous: string,
  headSha: string,
): Map<string, string> {
  const lines = previous.replaceAll("\r\n", "\n").split("\n");
  const range = sectionRange(lines);
  const ticks = new Map<string, string>();
  if (range === null) return ticks;
  const head = headSha.toLowerCase();
  for (const line of lines.slice(range.start, range.end)) {
    const sha = NAMED_AT.exec(line.trim())?.[1];
    const key = checkKey(line);
    if (sha !== undefined && key !== null && head.startsWith(sha)) {
      ticks.set(key, line.trim());
    }
  }
  return ticks;
}

export function withVerificationTicksForHead(
  previous: string,
  next: string,
  headSha: string,
): string {
  const ticks = ticksForHead(previous, headSha);
  if (ticks.size === 0) return next;
  const lines = next.split("\n");
  const range = sectionRange(lines);
  if (range === null) return next;
  return lines.map((line, index) => {
    if (index < range.start || index >= range.end) return line;
    const key = checkKey(line);
    return key === null ? line : ticks.get(key) ?? line;
  }).join("\n");
}
