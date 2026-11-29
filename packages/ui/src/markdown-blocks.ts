import {
  HEADING,
  MOST_TABLE_CELLS,
  readTable,
  startsTable,
} from "./markdown-lines.ts";

export type MarkdownBlock =
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "rule" }
  | { readonly kind: "code"; readonly language: string; readonly text: string }
  | { readonly kind: "html"; readonly text: string }
  | { readonly kind: "overflow"; readonly text: string }
  | {
    readonly kind: "table";
    readonly header: readonly string[];
    readonly rows: readonly (readonly string[])[];
  }
  | {
    readonly kind: "list";
    readonly ordered: boolean;
    readonly start: number;
    readonly items: readonly (readonly MarkdownBlock[])[];
  }
  | { readonly kind: "quote"; readonly blocks: readonly MarkdownBlock[] };

export const MOST_NESTING = 8;

const RULE_LINE = /^(-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})[ \t]*([A-Za-z0-9_+#.-]*)/;
const QUOTE = /^ {0,3}> ?/;
const MARKER = /^( *)([-*+]|[0-9]{1,9}[.)])(?: +([^]*))?$/;
const HTML_BLOCK =
  /^ {0,3}<(?:!--|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/i;
const HTML_TAG_LINE = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>\s*$/;

type TableBudget = { cells: number };

function indentOf(line: string): number {
  let spaces = 0;
  while (line[spaces] === " ") spaces++;
  return spaces;
}

function opensList(line: string) {
  const marker = MARKER.exec(line);
  if (!marker || marker[3] === undefined) return false;
  return !/[0-9]/.test(marker[2] ?? "") || /^1[.)]$/.test(marker[2] ?? "");
}

function interrupts(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? "";
  return HEADING.test(line) || FENCE.test(line) || RULE_LINE.test(line) ||
    QUOTE.test(line) || HTML_BLOCK.test(line) || opensList(line) ||
    startsTable(lines, index);
}

function startsHtml(line: string) {
  return HTML_BLOCK.test(line) || HTML_TAG_LINE.test(line);
}

function closesFence(line: string, fence: string) {
  const run = line.trim();
  return indentOf(line) <= 3 && run.length >= fence.length &&
    [...run].every((mark) => mark === fence[0]);
}

function readQuote(lines: readonly string[], index: number) {
  const quoted: string[] = [];
  let fence: string | undefined;
  let open = false;
  let end = index;
  while (end < lines.length) {
    const line = lines[end] ?? "";
    const marked = QUOTE.test(line);
    const wraps = open && line.trim() && !interrupts(lines, end) &&
      !MARKER.test(line);
    if (!marked && !wraps) break;
    const text = marked ? line.replace(QUOTE, "") : line;
    if (fence) {
      if (closesFence(text, fence)) fence = undefined;
      open = false;
    } else {
      fence = FENCE.exec(text)?.[1];
      open = !fence && Boolean(text.trim()) && !HEADING.test(text) &&
        !RULE_LINE.test(text);
    }
    quoted.push(text);
    end++;
  }
  return { quoted, end };
}

function readFence(lines: readonly string[], index: number) {
  const [, fence = "", language = ""] = FENCE.exec(lines[index] ?? "") ?? [];
  const indent = indentOf(lines[index] ?? "");
  const body: string[] = [];
  let end = index + 1;
  while (end < lines.length) {
    const line = lines[end] ?? "";
    if (closesFence(line, fence)) break;
    body.push(line.slice(Math.min(indent, indentOf(line))));
    end++;
  }
  const block: MarkdownBlock = {
    kind: "code",
    language: language.toLowerCase(),
    text: body.join("\n"),
  };
  return { block, end: end + 1 };
}

function readList(
  lines: readonly string[],
  index: number,
  depth: number,
  budget: TableBudget,
) {
  const first = MARKER.exec(lines[index] ?? "");
  const baseIndent = first?.[1]?.length ?? 0;
  const ordered = /[0-9]/.test(first?.[2] ?? "");
  const items: MarkdownBlock[][] = [];
  let end = index;
  while (end < lines.length) {
    const marker = MARKER.exec(lines[end] ?? "");
    if (
      !marker || (marker[1]?.length ?? 0) > baseIndent + 1 ||
      /[0-9]/.test(marker[2] ?? "") !== ordered ||
      RULE_LINE.test(lines[end] ?? "")
    ) break;
    const markerIndent = marker[1]?.length ?? 0;
    const contentIndent = markerIndent + (marker[2]?.length ?? 0) + 1;
    const body = [marker[3] ?? ""];
    end++;
    while (end < lines.length) {
      const line = lines[end] ?? "";
      if (!line.trim()) {
        let after = end + 1;
        while (after < lines.length && !lines[after]?.trim()) after++;
        if (indentOf(lines[after] ?? "") <= markerIndent + 1) {
          if (MARKER.test(lines[after] ?? "")) end = after;
          break;
        }
        while (end < after) {
          body.push("");
          end++;
        }
        continue;
      }
      const indent = indentOf(line);
      if (indent > markerIndent + 1) {
        body.push(line.slice(Math.min(indent, contentIndent)));
      } else if (interrupts(lines, end) || MARKER.test(line)) {
        break;
      } else {
        body.push(line);
      }
      end++;
    }
    items.push(readBlocks(body, depth + 1, budget));
  }
  const block: MarkdownBlock = {
    kind: "list",
    ordered,
    start: ordered ? Number.parseInt(first?.[2] ?? "1", 10) : 1,
    items,
  };
  return { block, end };
}

function readBlocks(
  lines: readonly string[],
  depth: number,
  budget: TableBudget,
): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const nests = depth < MOST_NESTING;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index++;
      continue;
    }
    if (FENCE.test(line)) {
      const { block, end } = readFence(lines, index);
      blocks.push(block);
      index = end;
      continue;
    }
    if (RULE_LINE.test(line)) {
      blocks.push({ kind: "rule" });
      index++;
      continue;
    }
    if (startsTable(lines, index)) {
      const { header, rows, overflow, cells, end } = readTable(
        lines,
        index,
        budget.cells,
      );
      budget.cells -= cells;
      index = end;
      if (header.length > 0) blocks.push({ kind: "table", header, rows });
      if (overflow.length > 0) {
        blocks.push({ kind: "overflow", text: overflow.join("\n") });
      }
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading?.[1] && heading[2]) {
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        text: heading[2],
      });
      index++;
      continue;
    }
    if (nests && QUOTE.test(line)) {
      const { quoted, end } = readQuote(lines, index);
      index = end;
      blocks.push({
        kind: "quote",
        blocks: readBlocks(quoted, depth + 1, budget),
      });
      continue;
    }
    if (nests && MARKER.exec(line)?.[3] !== undefined) {
      const { block, end } = readList(lines, index, depth, budget);
      blocks.push(block);
      index = end;
      continue;
    }
    if (startsHtml(line)) {
      const html: string[] = [];
      while (index < lines.length && lines[index]?.trim()) {
        html.push(lines[index++] ?? "");
      }
      blocks.push({ kind: "html", text: html.join("\n") });
      continue;
    }
    const paragraph = [line];
    index++;
    while (
      index < lines.length && lines[index]?.trim() &&
      !(nests ? interrupts(lines, index) : FENCE.test(lines[index] ?? ""))
    ) paragraph.push(lines[index++] ?? "");
    blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
  }
  return blocks;
}

export function markdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(
    /^[ \t]+/gm,
    (indent) => indent.replaceAll("\t", "    "),
  ).split("\n");
  return readBlocks(lines, 0, { cells: MOST_TABLE_CELLS });
}
