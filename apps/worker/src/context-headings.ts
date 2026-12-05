export const MAX_HEADINGS_PER_INPUT = 20;
export const MAX_HEADING_CHARACTERS = 120;

export type InputHeadings = Readonly<{
  headings: readonly string[];
  omitted: number;
}>;

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const CLOSING_MARKS = /(^|[ \t]+)#+[ \t]*$/;

function isMarkdown(mediaType: string): boolean {
  return mediaType.split(";")[0]!.trim().toLowerCase() === "text/markdown";
}

function withoutFrontMatter(lines: readonly string[]): readonly string[] {
  if (lines[0]?.trimEnd() !== "---") return lines;
  const end = lines.findIndex((line, index) =>
    index > 0 && (line.trimEnd() === "---" || line.trimEnd() === "...")
  );
  return end === -1 ? lines : lines.slice(end + 1);
}

function clipped(text: string): string {
  const characters = [...text];
  return characters.length <= MAX_HEADING_CHARACTERS
    ? text
    : `${characters.slice(0, MAX_HEADING_CHARACTERS - 1).join("")}…`;
}

function markdownHeadings(text: string): readonly string[] {
  const found: string[] = [];
  let openFence: string | null = null;
  for (const line of withoutFrontMatter(text.split(/\r\n|\r|\n/))) {
    const fence = FENCE.exec(line);
    if (openFence !== null) {
      if (fence && fence[1]!.startsWith(openFence) && fence[2]!.trim() === "") {
        openFence = null;
      }
      continue;
    }
    if (fence && !(fence[1]!.startsWith("`") && fence[2]!.includes("`"))) {
      openFence = fence[1]!;
      continue;
    }
    const heading = HEADING.exec(line);
    if (!heading) continue;
    const title = (heading[2] ?? "").replace(CLOSING_MARKS, "").trim();
    if (title !== "") found.push(`${heading[1]} ${clipped(title)}`);
  }
  return found;
}

export function inputHeadings(
  mediaType: string,
  bytes: Uint8Array,
): InputHeadings | null {
  if (!isMarkdown(mediaType)) return null;
  const found = markdownHeadings(new TextDecoder().decode(bytes));
  if (found.length === 0) return null;
  return {
    headings: found.slice(0, MAX_HEADINGS_PER_INPUT),
    omitted: Math.max(0, found.length - MAX_HEADINGS_PER_INPUT),
  };
}
