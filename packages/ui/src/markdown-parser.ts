import createMarkdownIt, {
  type MarkdownIt,
  type StateBlock,
  type StateInline,
} from "markdown-it";

export const MOST_NESTING = 8;

const HTML_BLOCK =
  /^<(?:!--|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/i;
const HTML_TAG_LINE = /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>\s*$/;
const WORD = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;
const SPACE = /\s/u;
const WILDCARD_ROOT = /^\/\*{1,2}\./;
const WILDCARD_STEM = /^(?:[._-][\p{L}\p{N}{*]|\/|\{)/u;
const WILDCARD_SEGMENT = /^(?:\/|\{)/;
const FILE_ENDING = /^\.\p{L}/u;
const LIST_MARKER = /^(?:[-+*]|[0-9]{1,9}[.)]) +/;

function htmlAsText(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
  const line = state.src.slice(
    state.bMarks[startLine]! + state.tShift[startLine]!,
    state.eMarks[startLine],
  );
  const interrupts = HTML_BLOCK.test(line);
  if (!interrupts && (silent || !HTML_TAG_LINE.test(line))) return false;
  if (silent) return true;
  let end = startLine + 1;
  while (
    end < endLine && !state.isEmpty(end) &&
    state.sCount[end]! >= state.blkIndent
  ) end++;
  const token = state.push("html_text", "", 0);
  token.content = state.getLines(startLine, end, state.blkIndent, false);
  state.line = end;
  return true;
}

function characterBefore(text: string, at: number): string {
  return Array.from(text.slice(Math.max(0, at - 2), at)).at(-1) ?? " ";
}

function characterAt(text: string, at: number): string {
  const code = text.codePointAt(at);
  return code === undefined ? " " : String.fromCodePoint(code);
}

function wildcardAware(state: StateInline, silent: boolean): boolean {
  const { src, pos } = state;
  const marker = src.charCodeAt(pos);
  const star = src[pos] === "*";
  if (silent || (!star && src[pos] !== "_")) return false;
  const scanned = state.scanDelims(pos, star);
  const end = pos + scanned.length;
  const before = characterBefore(src, pos);
  const after = characterAt(src, end);
  const rest = src.slice(end, end + 4);
  const literal = star &&
    ((DIGIT.test(before) && DIGIT.test(after)) ||
      (!WORD.test(before) && WILDCARD_ROOT.test(rest)));
  const stem = scanned.length === 1 ? WILDCARD_STEM : WILDCARD_SEGMENT;
  const canOpen = !literal && scanned.can_open &&
    !(star && before === "/" && stem.test(rest));
  const dunderFile = !star && scanned.length === 2 && WORD.test(before) &&
    FILE_ENDING.test(rest);
  const canClose = !literal && !dunderFile && scanned.can_close;
  for (let index = 0; index < scanned.length; index++) {
    const token = state.push("text", "", 0);
    token.content = src[pos]!;
    state.delimiters.push({
      marker,
      length: scanned.length,
      token: state.tokens.length - 1,
      end: -1,
      open: canOpen,
      close: canClose,
    });
  }
  state.pos = end;
  return true;
}

type Delimiters = StateInline["delimiters"];

type Scan = { readonly line: number; readonly raises: number | undefined };

type NestingEnv = {
  depth?: number;
  scanned?: Map<number, Scan>;
  raises?: number;
  typedIndents?: Map<number, number>;
};

type StarRuns = { readonly after: Int32Array; readonly before: Int32Array };

function starRuns(tokens: StateInline["tokens"]): StarRuns {
  const after = new Int32Array(tokens.length + 1).fill(tokens.length);
  const before = new Int32Array(tokens.length).fill(-1);
  for (let index = tokens.length - 1; index >= 0; index--) {
    after[index] = tokens[index]!.content === "*" ? after[index + 1]! : index;
  }
  for (let index = 0; index < tokens.length; index++) {
    before[index] = tokens[index]!.content !== "*"
      ? index
      : index > 0
      ? before[index - 1]!
      : -1;
  }
  return { after, before };
}

function spansAPath(
  state: StateInline,
  runs: StarRuns,
  from: number,
  to: number,
  double: boolean,
): boolean {
  const first = Math.min(runs.after[from]!, to);
  const last = Math.max(runs.before[to - 1]!, first);
  if (!state.tokens[last]?.content.endsWith("/")) return false;
  const opening = state.tokens[first]!.content;
  if (!double || opening.startsWith("/")) return true;
  if (!opening.startsWith(".")) return false;
  for (let index = first; index <= last; index++) {
    const token = state.tokens[index]!;
    if (token.type === "softbreak" || SPACE.test(token.content)) return true;
  }
  return false;
}

function unpairPaths(
  state: StateInline,
  runs: StarRuns,
  delimiters: Delimiters,
): void {
  for (const opener of delimiters) {
    if (opener.end === -1 || opener.marker !== 0x2a) continue;
    const closer = delimiters[opener.end]!;
    const double = (opener.length ?? 0) > 1 && (closer.length ?? 0) > 1;
    if (spansAPath(state, runs, opener.token + 1, closer.token, double)) {
      opener.end = -1;
    }
  }
}

function keepPathPatterns(state: StateInline): void {
  const runs = starRuns(state.tokens);
  unpairPaths(state, runs, state.delimiters);
  for (const meta of state.tokens_meta) {
    if (meta?.delimiters) unpairPaths(state, runs, meta.delimiters);
  }
}

function contentColumn(state: StateBlock, line: number): number | null {
  const text = state.src.slice(
    state.bMarks[line]! + state.tShift[line]!,
    state.eMarks[line],
  );
  const marker = LIST_MARKER.exec(text);
  return marker ? state.sCount[line]! + marker[0].length : null;
}

function nestAtTwoSpaces(
  state: StateBlock,
  startLine: number,
  endLine: number,
): void {
  let column = contentColumn(state, startLine);
  if (column === null) return;
  const nested = state.sCount[startLine]! + 2;
  const env = state.env as NestingEnv;
  const scanned = env.scanned ??= new Map();
  const typedIndents = env.typedIndents ??= new Map();
  const earlier = scanned.get(nested);
  const known = earlier?.raises === env.raises ? earlier?.line ?? 0 : 0;
  let line = startLine + 1;
  for (; line < endLine; line++) {
    if (state.isEmpty(line)) continue;
    const indent = state.sCount[line]!;
    if (indent < nested) {
      if (line < known) break;
      column = contentColumn(state, line);
      if (column === null) break;
    } else if (indent < column) {
      const offset = state.bMarks[line]!;
      if (!typedIndents.has(offset)) typedIndents.set(offset, indent);
      state.sCount[line] = column;
      env.raises = (env.raises ?? 0) + 1;
    }
  }
  scanned.set(nested, { line: Math.max(line, known), raises: env.raises });
}

function limitNesting(parser: MarkdownIt, name: string): void {
  const { fn, alt } = parser.block.ruler.__rules__.find((rule) =>
    rule.name === name
  )!;
  parser.block.ruler.at(name, (state, startLine, endLine, silent) => {
    const env = state.env as NestingEnv;
    const depth = env.depth ?? 0;
    if (depth >= MOST_NESTING) return false;
    if (name === "list" && !silent) nestAtTwoSpaces(state, startLine, endLine);
    const scannedOutside = env.scanned;
    if (name === "blockquote") env.scanned = undefined;
    env.depth = depth + 1;
    const matched = fn(state, startLine, endLine, silent);
    env.depth = depth;
    if (name === "blockquote") env.scanned = scannedOutside;
    return matched;
  }, { alt });
}

function stripFencesAsTyped(parser: MarkdownIt): void {
  const { fn, alt } = parser.block.ruler.__rules__.find((rule) =>
    rule.name === "fence"
  )!;
  parser.block.ruler.at("fence", (state, startLine, endLine, silent) => {
    const typed = (state.env as NestingEnv).typedIndents?.get(
      state.bMarks[startLine]!,
    );
    if (typed === undefined) return fn(state, startLine, endLine, silent);
    const nested = state.sCount[startLine]!;
    state.sCount[startLine] = typed;
    const matched = fn(state, startLine, endLine, silent);
    state.sCount[startLine] = nested;
    return matched;
  }, { alt });
}

export function markdownParser(): MarkdownIt {
  const parser = createMarkdownIt();
  parser.normalizeLink = (url) => url;
  parser.normalizeLinkText = (url) => url;
  limitNesting(parser, "blockquote");
  limitNesting(parser, "list");
  stripFencesAsTyped(parser);
  parser.block.ruler.before("paragraph", "html_text", htmlAsText, {
    alt: ["paragraph", "reference", "blockquote"],
  });
  parser.inline.ruler.before("emphasis", "wildcard_aware", wildcardAware);
  parser.inline.ruler2.after(
    "balance_pairs",
    "path_patterns",
    keepPathPatterns,
  );
  return parser;
}
