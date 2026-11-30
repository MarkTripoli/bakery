import { YAMLParseError } from "yaml";

export type YamlFault = Readonly<
  | {
    kind: "bracket_unclosed";
    line: number;
    column: number;
    key: string;
    bracket: string;
  }
  | { kind: "tab_indent"; line: number; column: number }
  | {
    kind: "duplicate_key";
    line: number;
    column: number;
    key: string;
    firstLine: number;
  }
  | {
    kind: "colon_in_value";
    line: number;
    column: number;
    key: string;
    word: string;
  }
  | { kind: "colon_space_missing"; line: number; column: number }
  | {
    kind: "quote_unclosed";
    line: number;
    column: number;
    quoteColumn: number;
  }
  | { kind: "indent_mismatch"; line: number; column: number }
  | { kind: "alias_unsupported"; line: number; column: number }
  | { kind: "tag_unsupported"; line: number; column: number }
  | { kind: "unreadable"; line: number; column: number }
>;

function quotedValueWord(text: string, colon: number): string {
  const before = text.slice(0, colon).split(/[.!?]\s+/).pop() ?? "";
  return before.trim().split(/\s+/).slice(-2).join(" ");
}

function bracketCloses(
  lines: readonly string[],
  first: number,
  column: number,
): boolean {
  let depth = 0;
  let quote = "";
  let previous = "";
  for (let index = first; index < lines.length; index++) {
    const line = lines[index]!;
    for (let at = index === first ? column : 0; at < line.length; at++) {
      const char = line[at]!;
      if (quote) {
        if (char === "\\" && quote === '"') at++;
        else if (char === quote) quote = "";
        continue;
      }
      if ((char === '"' || char === "'") && "[{,:".includes(previous)) {
        quote = char;
      } else if (char === "[" || char === "{") {
        depth++;
      } else if ((char === "]" || char === "}") && --depth === 0) {
        return true;
      }
      if (char.trim()) previous = char;
    }
  }
  return false;
}

function unclosedBracketField(
  lines: readonly string[],
  lastLine: number,
): { index: number; column: number; key: string; bracket: string } | undefined {
  for (let index = Math.min(lastLine, lines.length) - 1; index >= 0; index--) {
    const field = /^([A-Za-z0-9_-]+)\s*:\s*([[{])(.*)$/.exec(lines[index]!);
    if (!field) continue;
    const bracket = field[2]!;
    const opening = lines[index]!.indexOf(bracket);
    if (bracketCloses(lines, index, opening)) continue;
    return { index, column: opening + 1, key: field[1]!, bracket };
  }
  return undefined;
}

function unclosedQuoteField(
  lines: readonly string[],
  lastLine: number,
): { index: number; column: number } | undefined {
  for (let index = Math.min(lastLine, lines.length) - 1; index >= 0; index--) {
    const line = lines[index]!;
    const field = /^\s*(?:-\s+)?[A-Za-z0-9_-]+\s*:\s*(["'])/.exec(line);
    if (!field) continue;
    const quote = field[1]!;
    const opening = field[0].length - 1;
    const rest = line.slice(opening + 1);
    const closes = quote === '"' ? /(^|[^\\])"/.test(rest) : rest.includes("'");
    return closes ? undefined : { index, column: opening + 1 };
  }
  return undefined;
}

const UNSUPPORTED_ALIAS_CODES = new Set([
  "BAD_ALIAS",
  "ALIAS_PROPS",
  "MULTIPLE_ANCHORS",
]);

const UNSUPPORTED_TAG_CODES = new Set(["MULTIPLE_TAGS", "TAG_RESOLVE_FAILED"]);

const VALUE_COLON_CODES = new Set([
  "BLOCK_AS_IMPLICIT_KEY",
  "MULTILINE_IMPLICIT_KEY",
  "UNEXPECTED_TOKEN",
]);

export function classifyYamlFault(
  error: unknown,
  lines: readonly string[],
): YamlFault {
  const position = error instanceof YAMLParseError
    ? error.linePos?.[0]
    : undefined;
  const line = position?.line ?? 1;
  const column = position?.col ?? 1;
  const code = error instanceof YAMLParseError ? error.code : undefined;
  const text = lines[line - 1] ?? "";
  const field = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(text);
  const unclosed = unclosedBracketField(lines, line);
  if (unclosed) {
    return {
      kind: "bracket_unclosed",
      line: unclosed.index + 1,
      column: unclosed.column,
      key: unclosed.key,
      bracket: unclosed.bracket,
    };
  }
  if (code === "TAB_AS_INDENT" || /^\s*\t/.test(text)) {
    return { kind: "tab_indent", line, column: 1 };
  }
  if (code === "DUPLICATE_KEY" && field) {
    const key = field[1]!;
    const firstLine = lines.findIndex((candidate) =>
      candidate.startsWith(key) && /^\s*:/.test(candidate.slice(key.length))
    ) + 1;
    return { kind: "duplicate_key", line, column, key, firstLine };
  }
  if (
    code && VALUE_COLON_CODES.has(code) && field && field[2]!.includes(": ")
  ) {
    const value = field[2]!;
    const colon = value.indexOf(": ");
    return {
      kind: "colon_in_value",
      line,
      column: text.length - value.length + colon + 1,
      key: field[1]!,
      word: quotedValueWord(value, colon),
    };
  }
  if (/^[A-Za-z0-9_-]+:[^\s]/.test(text)) {
    return { kind: "colon_space_missing", line, column };
  }
  const quoted = unclosedQuoteField(lines, line);
  if (quoted) {
    return {
      kind: "quote_unclosed",
      line: quoted.index + 1,
      column: quoted.column,
      quoteColumn: quoted.column,
    };
  }
  if (code === "BAD_INDENT") return { kind: "indent_mismatch", line, column };
  if (code && UNSUPPORTED_TAG_CODES.has(code)) {
    return { kind: "tag_unsupported", line, column };
  }
  if (
    (code && UNSUPPORTED_ALIAS_CODES.has(code)) ||
    /alias|anchor/i.test(error instanceof Error ? error.message : "")
  ) {
    return { kind: "alias_unsupported", line, column };
  }
  return { kind: "unreadable", line, column };
}
