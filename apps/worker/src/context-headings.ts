export const MAX_HEADINGS_PER_INPUT = 20;
export const MAX_HEADING_CHARACTERS = 120;

export type InputHeadings = Readonly<{
  headings: readonly string[];
  omitted: number;
}>;

type Fence = Readonly<{ mark: string; length: number; rest: string }>;

const BLANKS = " \t";
const CLIP_WINDOW = (MAX_HEADING_CHARACTERS + 1) * 2;

function isMarkdown(mediaType: string): boolean {
  return mediaType.split(";")[0]!.trim().toLowerCase() === "text/markdown";
}

function runFrom(text: string, start: number, mark: string): number {
  let end = start;
  while (text[end] === mark) end += 1;
  return end - start;
}

function endWithout(text: string, end: number, marks: string): number {
  let at = end;
  while (at > 0 && marks.includes(text[at - 1]!)) at -= 1;
  return at;
}

function isYamlLine(line: string): boolean {
  if (line.trim() === "" || " \t#-".includes(line[0]!)) return true;
  const colon = line.indexOf(":");
  const after = line[colon + 1];
  return colon > 0 && (after === undefined || BLANKS.includes(after));
}

function withoutFrontMatter(lines: readonly string[]): readonly string[] {
  if (lines[0]?.trimEnd() !== "---" || lines[1]?.trim() === "") return lines;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    const marker = line.trimEnd();
    if (marker === "---" || marker === "...") return lines.slice(index + 1);
    if (!isYamlLine(line)) return lines;
  }
  return lines;
}

function clipped(text: string): string {
  const characters = [...text.slice(0, CLIP_WINDOW)];
  return characters.length <= MAX_HEADING_CHARACTERS
    ? text
    : `${characters.slice(0, MAX_HEADING_CHARACTERS - 1).join("")}…`;
}

function fenceAt(body: string): Fence | null {
  const mark = body[0];
  if (mark !== "`" && mark !== "~") return null;
  const length = runFrom(body, 0, mark);
  if (length < 3) return null;
  return { mark, length, rest: body.slice(length) };
}

function opensFence(fence: Fence): boolean {
  return fence.mark === "~" || !fence.rest.includes("`");
}

function closesFence(fence: Fence, open: Fence): boolean {
  return fence.mark === open.mark && fence.length >= open.length &&
    fence.rest.trim() === "";
}

function withoutClosingMarks(text: string): string {
  const marksEnd = endWithout(text, text.length, BLANKS);
  const marksStart = endWithout(text, marksEnd, "#");
  const closes = marksStart < marksEnd &&
    BLANKS.includes(text[marksStart - 1] ?? "#");
  return closes ? text.slice(0, marksStart) : text;
}

function hashHeading(body: string) {
  const level = runFrom(body, 0, "#");
  const after = body[level];
  if (level < 1 || level > 6) return null;
  if (after !== undefined && !BLANKS.includes(after)) return null;
  return { level, title: withoutClosingMarks(body.slice(level)).trim() };
}

function underlineLevel(body: string): number | null {
  const mark = body[0];
  if (mark !== "=" && mark !== "-") return null;
  if (body.slice(runFrom(body, 0, mark)).trim() !== "") return null;
  return mark === "=" ? 1 : 2;
}

function isThematicBreak(body: string): boolean {
  const mark = body[0];
  if (mark !== "*" && mark !== "-" && mark !== "_") return false;
  let count = 0;
  for (const character of body) {
    if (character === mark) count += 1;
    else if (!BLANKS.includes(character)) return false;
  }
  return count >= 3;
}

const LIST_OR_QUOTE = /^(?:>|<|\||[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$))/;

function extended(paragraph: string, line: string): string {
  if (paragraph.length > CLIP_WINDOW) return paragraph;
  const words = line.trim().slice(0, CLIP_WINDOW + 1);
  return paragraph === "" ? words : `${paragraph} ${words}`;
}

function markdownHeadings(text: string): InputHeadings {
  const headings: string[] = [];
  let total = 0;
  const found = (level: number, title: string) => {
    if (title === "") return;
    total += 1;
    if (headings.length < MAX_HEADINGS_PER_INPUT) {
      headings.push(`${"#".repeat(level)} ${clipped(title)}`);
    }
  };
  let openFence: Fence | null = null;
  let paragraph = "";
  let inBlock = false;
  for (const line of withoutFrontMatter(text.split(/\r\n|\r|\n/))) {
    const indent = runFrom(line, 0, " ");
    const body = line.slice(indent);
    const indented = indent > 3 || body.startsWith("\t");
    const fence = indented ? null : fenceAt(body);
    if (openFence) {
      if (fence && closesFence(fence, openFence)) openFence = null;
      continue;
    }
    if (body.trim() === "") {
      paragraph = "";
      inBlock = false;
      continue;
    }
    if (indented) {
      if (paragraph !== "") paragraph = extended(paragraph, body);
      continue;
    }
    const underline = paragraph === "" ? null : underlineLevel(body);
    const hash = hashHeading(body);
    if (underline !== null) {
      found(underline, paragraph);
    } else if (fence && opensFence(fence)) {
      openFence = fence;
    } else if (hash) {
      found(hash.level, hash.title);
    } else if (!isThematicBreak(body)) {
      if (LIST_OR_QUOTE.test(body)) {
        paragraph = "";
        inBlock = true;
      } else if (!inBlock) {
        paragraph = extended(paragraph, body);
      }
      continue;
    }
    paragraph = "";
    inBlock = false;
  }
  return { headings, omitted: total - headings.length };
}

export function inputHeadings(
  mediaType: string,
  bytes: Uint8Array,
): InputHeadings | null {
  if (!isMarkdown(mediaType)) return null;
  const outline = markdownHeadings(new TextDecoder().decode(bytes));
  return outline.headings.length === 0 ? null : outline;
}
