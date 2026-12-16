export type DiffLineKind = "added" | "removed" | "context" | "hunk" | "note";

export type DiffLine = {
  readonly kind: DiffLineKind;
  readonly sign: string;
  readonly text: string;
};

export type DiffReviewLine = {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldNumber?: number;
  readonly newNumber?: number;
};

export type DiffFile = {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly DiffLine[];
};

export const DIFF_SIGNS = {
  added: "+",
  removed: "\u2212",
  context: "\u00a0",
} as const;

export const DIFF_HEADER_LINE =
  /^(index |old mode |new mode |deleted file mode |new file mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to |Binary files )/;

export const INVISIBLE_CHARACTER =
  /(?![\t\n])\p{Cc}|(?!\u200c|\u200d)\p{Cf}|(?![\ufe00-\ufe0f])(?!\u200c|\u200d)\p{Default_Ignorable_Code_Point}|[\u2028\u2029]|(?<![\p{Extended_Pictographic}\p{Script=Han}0-9#*])[\ufe00-\ufe0f]|(?<=\p{Script=Han})[\ufe03-\ufe0f]|(?<=[0-9#*])(?!\ufe0f\u20e3)[\ufe00-\ufe0f]|(?<![\p{scx=Arab}\p{scx=Syrc}\p{scx=Mong}\p{scx=Nkoo}\p{scx=Adlm}\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}\p{scx=Sinh}\p{scx=Khmr}\p{scx=Mymr}\p{Extended_Pictographic}\p{Emoji_Modifier}])(?<!\p{Extended_Pictographic}[\ufe00-\ufe0f])(?:\u200c|\u200d)|(?:\u200c|\u200d)(?![\p{scx=Arab}\p{scx=Syrc}\p{scx=Mong}\p{scx=Nkoo}\p{scx=Adlm}\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}\p{scx=Sinh}\p{scx=Khmr}\p{scx=Mymr}\p{Extended_Pictographic}])/gu;

export function carriageReturnsAreTransport(lines: readonly string[]): boolean {
  const filled = lines.slice(0, -1).filter((line) => line !== "");
  return filled.length > 0 && filled.every((line) => line.endsWith("\r"));
}

export function withoutTransportReturns(text: string): string {
  const lines = text.split("\n");
  return carriageReturnsAreTransport(lines)
    ? lines.map((line) => line.endsWith("\r") ? line.slice(0, -1) : line)
      .join("\n")
    : text;
}

export type TextPart = Readonly<{ text: string; mark: boolean }>;

export function markLabel(character: string): string {
  return character === "\r"
    ? "\u240d"
    : `U+${
      character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")
    }`;
}

export function splitMarks(text: string): readonly TextPart[] {
  const parts: TextPart[] = [];
  let from = 0;
  for (const match of text.matchAll(INVISIBLE_CHARACTER)) {
    if (match.index > from) {
      parts.push({ text: text.slice(from, match.index), mark: false });
    }
    parts.push({ text: markLabel(match[0]), mark: true });
    from = match.index + match[0].length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), mark: false });
  return parts;
}

export function markInvisible(text: string): string {
  return splitMarks(text).map((part) =>
    !part.mark
      ? part.text
      : part.text === "\u240d"
      ? part.text
      : `<${part.text}>`
  ).join("");
}

export function isolatePath(path: string): string {
  return `\u2066${markInvisible(path)}\u2069`;
}

export function diffSideName(name: string): string {
  return name === "/dev/null" ? "" : name.replace(/^[ab]\//, "");
}

function pathOf(header: string): string {
  return diffSideName(header.slice(4).split("\t")[0] ?? "");
}

function emptyFile(path: string): {
  path: string;
  added: number;
  removed: number;
  lines: DiffLine[];
} {
  return { path, added: 0, removed: 0, lines: [] };
}

export function parseDiff(code: string): readonly DiffFile[] {
  const files: ReturnType<typeof emptyFile>[] = [];
  const held: { file: ReturnType<typeof emptyFile> | null } = { file: null };
  let inHunk = false;
  let oldPath = "";
  const open = (path: string) => {
    const created = emptyFile(path);
    held.file = created;
    files.push(created);
    inHunk = false;
    oldPath = "";
    return created;
  };
  for (const line of code.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const named = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      open(named?.[2] ?? "");
      continue;
    }
    if (!inHunk && line.startsWith("--- ")) {
      oldPath = pathOf(line);
      if (held.file === null) open("");
      continue;
    }
    if (!inHunk && line.startsWith("+++ ")) {
      const target = pathOf(line);
      if (held.file === null) open(target || oldPath);
      else if (held.file.path === "" || held.file.lines.length === 0) {
        held.file.path = target || oldPath || held.file.path;
      }
      continue;
    }
    if (!inHunk && DIFF_HEADER_LINE.test(line)) continue;
    const file = held.file ?? open("");
    if (line.startsWith("@@")) {
      inHunk = true;
      file.lines.push({ kind: "hunk", sign: "", text: line });
    } else if (line.startsWith("+")) {
      inHunk = true;
      file.added++;
      file.lines.push({
        kind: "added",
        sign: DIFF_SIGNS.added,
        text: line.slice(1),
      });
    } else if (line.startsWith("-")) {
      inHunk = true;
      file.removed++;
      file.lines.push({
        kind: "removed",
        sign: DIFF_SIGNS.removed,
        text: line.slice(1),
      });
    } else if (line.startsWith(" ")) {
      inHunk = true;
      file.lines.push({
        kind: "context",
        sign: DIFF_SIGNS.context,
        text: line.slice(1),
      });
    } else if (line.startsWith("\\")) {
      file.lines.push({ kind: "note", sign: "", text: line });
    } else if (line !== "") {
      file.lines.push({ kind: "context", sign: "", text: line });
    }
  }
  return files;
}

export type DiffReviewFile = {
  readonly path: string;
  readonly counts?: { readonly added: number; readonly removed: number };
  readonly countsNote?: string;
  readonly status?: string;
  readonly notice?: string;
  readonly announcement: string;
  readonly lines: readonly DiffReviewLine[];
};

export type DiffReviewLabels = {
  readonly files: string;
  readonly oldLine: string;
  readonly newLine: string;
  readonly change: string;
  readonly moreLines: string;
  readonly moreFiles: string;
  readonly filesShown: (shown: string, total: string) => string;
  readonly added: string;
  readonly removed: string;
};

export type DiffPosition = Readonly<{ file: number; scroll: number }>;

export function diffFileOptionLabel(
  file: DiffReviewFile,
  format: (value: number) => string,
): string {
  const slash = file.path.lastIndexOf("/");
  const name = file.path.slice(slash + 1);
  const folder = slash > 0 ? file.path.slice(0, slash) : "";
  return [
    name === "" ? isolatePath(file.path) : isolatePath(name),
    name === "" ? "" : folder === "" ? "" : isolatePath(folder),
    file.counts === undefined
      ? ""
      : `\u2066${DIFF_SIGNS.added}${
        format(file.counts.added)
      } ${DIFF_SIGNS.removed}${format(file.counts.removed)}\u2069`,
    file.countsNote,
    file.status,
  ].filter(Boolean).join(" · ");
}

export function splitIndent(text: string): readonly [string, string] {
  const indent = /^[ \t]*/.exec(text)?.[0] ?? "";
  return [indent, text.slice(indent.length)];
}

export type PatchLine = DiffReviewLine;

export type PatchFile = Readonly<{
  path: string;
  previousPath?: string;
  status: "modified" | "added" | "deleted" | "renamed" | "copied";
  binary: boolean;
  partial: boolean;
  oldMode?: string;
  newMode?: string;
  added: number;
  removed: number;
  lines: readonly PatchLine[];
}>;

type Draft = {
  path: string;
  previousPath?: string;
  status: PatchFile["status"];
  binary: boolean;
  partial: boolean;
  oldMode?: string;
  newMode?: string;
  added: number;
  removed: number;
  lines: PatchLine[];
  needsHunk: boolean;
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const QUOTED_NAME = /^"(?:[^"\\]|\\.)*"/;
const MODE_HEADER =
  /^(old mode|new mode|new file mode|deleted file mode) ([0-7]+)$/;
const ESCAPES: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};

function unquoted(name: string): string {
  if (!name.startsWith('"') || !name.endsWith('"')) return name;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const match of name.slice(1, -1).matchAll(/\\([0-7]{3}|.)|[^\\]+/g)) {
    const escape = match[1];
    if (escape?.length === 3) {
      chunks.push(Uint8Array.of(Number.parseInt(escape, 8)));
    } else {
      const plain = escape === undefined ? match[0] : ESCAPES[escape] ?? escape;
      chunks.push(encoder.encode(plain));
    }
  }
  const bytes = new Uint8Array(
    chunks.reduce((length, chunk) => length + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}

function sideName(name: string, prefixed = true): string {
  const plain = unquoted(name);
  return prefixed ? diffSideName(plain) : plain === "/dev/null" ? "" : plain;
}

function headerName(line: string, prefixed = true): string | null {
  const name = sideName(line.slice(4).split("\t")[0]!, prefixed);
  return name === "" ? null : name;
}

function gitLineUsesPrefixes(rest: string): boolean {
  return /^"?a\//.test(rest) && / "?b\//.test(rest);
}

function headersUsePrefixes(before: string, after: string): boolean {
  const name = (line: string) => unquoted(line.slice(4).split("\t")[0]!);
  const old = name(before);
  const next = name(after);
  return (old === "/dev/null" || old.startsWith("a/")) &&
    (next === "/dev/null" || next.startsWith("b/"));
}

function mnemonicNames(rest: string): readonly [string, string] | null {
  const middle = rest.length >> 1;
  if (rest.length % 2 === 0 || rest[middle] !== " ") return null;
  const before = rest.slice(0, middle);
  const after = rest.slice(middle + 1);
  if (before === after) return [before, after];
  const marked = /^[a-z0-9]\//;
  return marked.test(before) && marked.test(after) &&
      before.slice(2) === after.slice(2)
    ? [before.slice(2), after.slice(2)]
    : null;
}

function gitNames(
  rest: string,
  prefixed: boolean,
): readonly [string, string] | null {
  const quoted = QUOTED_NAME.exec(rest)?.[0];
  if (quoted !== undefined) {
    return [
      sideName(quoted, prefixed),
      sideName(rest.slice(quoted.length + 1), prefixed),
    ];
  }
  const whole = mnemonicNames(rest);
  if (whole !== null && whole[0] === whole[1]) return whole;
  const splits = [...rest.matchAll(/ (?="?b\/)/g)].map((match) => {
    const before = sideName(rest.slice(0, match.index), prefixed);
    const after = sideName(rest.slice(match.index + 1), prefixed);
    return [before, after] as const;
  });
  return splits.find(([before, after]) => before === after) ?? splits[0] ??
    whole;
}

function draft(path: string, previousPath?: string): Draft {
  return {
    path,
    previousPath,
    status: "modified",
    binary: false,
    partial: false,
    added: 0,
    removed: 0,
    lines: [],
    needsHunk: false,
  };
}

function readHunk(
  file: Draft,
  lines: readonly string[],
  start: number,
  header: RegExpExecArray,
  truncated: boolean,
): number | null {
  let oldNumber = Number(header[1]);
  let oldLeft = Number(header[2] ?? 1);
  let newNumber = Number(header[3]);
  let newLeft = Number(header[4] ?? 1);
  file.lines.push({ kind: "hunk", text: withoutReturn(lines[start]!) });
  let index = start + 1;
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    const sign = line[0] ?? " ";
    const text = line.slice(1);
    if (sign === "\\") {
      file.lines.push({ kind: "note", text: withoutReturn(line) });
    } else if (oldLeft === 0 && newLeft === 0) {
      break;
    } else if (sign === "+" && newLeft > 0) {
      file.lines.push({ kind: "added", text, newNumber: newNumber++ });
      file.added++;
      newLeft--;
    } else if (sign === "-" && oldLeft > 0) {
      file.lines.push({ kind: "removed", text, oldNumber: oldNumber++ });
      file.removed++;
      oldLeft--;
    } else if (sign === " " && oldLeft > 0 && newLeft > 0) {
      file.lines.push({
        kind: "context",
        text,
        oldNumber: oldNumber++,
        newNumber: newNumber++,
      });
      oldLeft--;
      newLeft--;
    } else return null;
  }
  if ((oldLeft > 0 || newLeft > 0) && !truncated) return null;
  return index - 1;
}

function withoutReturn(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function readExtendedHeader(file: Draft, line: string): boolean {
  const moved = /^(rename|copy) (from|to) (.*)$/.exec(line);
  const mode = MODE_HEADER.exec(line);
  if (moved) {
    file.status = moved[1] === "rename" ? "renamed" : "copied";
    if (moved[2] === "from") file.previousPath = unquoted(moved[3]!);
    else file.path = unquoted(moved[3]!);
  } else if (mode) {
    if (mode[1] === "new file mode") file.status = "added";
    if (mode[1] === "deleted file mode") file.status = "deleted";
    if (mode[1] === "old mode" || mode[1] === "deleted file mode") {
      file.oldMode = mode[2];
    } else file.newMode = mode[2];
  } else return DIFF_HEADER_LINE.test(line);
  return true;
}

function sameFile(named: string, known: string): boolean {
  const extra = (longer: string, shorter: string) =>
    longer.endsWith(`/${shorter}`) &&
    !longer.slice(0, -shorter.length - 1).includes("/");
  return named === known || extra(named, known) || extra(known, named);
}

function nameFile(file: Draft, before: string | null, after: string | null) {
  const named = after ?? before ?? "";
  if (file.path === "" || !sameFile(named, file.path)) file.path = named;
  if (before === null) file.status = "added";
  if (after === null) file.status = "deleted";
}

export type PatchSummary = Readonly<
  { files: number; added: number; removed: number }
>;

export function summarizePatch(text: string): PatchSummary | null {
  const files = parsePatch(text);
  if (
    files === null ||
    files.some((file) => file.binary || file.lines.length === 0)
  ) {
    return null;
  }
  return {
    files: files.length,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
  };
}

export function diffFiles(
  code: string,
  truncated = false,
): readonly DiffFile[] {
  const files = parsePatch(code, truncated);
  if (files === null) return parseDiff(withoutTransportReturns(code));
  return files.map((file) => ({
    path: file.path,
    added: file.added,
    removed: file.removed,
    lines: file.lines.map((line): DiffLine => ({
      kind: line.kind,
      sign: line.kind === "added" || line.kind === "removed" ||
          line.kind === "context"
        ? DIFF_SIGNS[line.kind]
        : "",
      text: line.text,
    })),
  }));
}

export const PATCH_PARSE_LIMIT = 2 * 1024 * 1024;

export function parsePatchHead(
  patch: string,
  limit = PATCH_PARSE_LIMIT,
): readonly PatchFile[] | null {
  if (patch.length <= limit) return parsePatch(patch);
  const head = patch.slice(0, limit);
  return parsePatch(head, true);
}

export function parsePatch(
  patch: string,
  truncated = false,
): readonly PatchFile[] | null {
  const lines = patch.split("\n");
  if (carriageReturnsAreTransport(lines)) {
    lines.splice(0, lines.length, ...lines.map(withoutReturn));
  }
  if (truncated || lines.at(-1) === "") lines.pop();
  const files: Draft[] = [];
  let file: Draft | null = null;
  let section: "outside" | "header" | "body" = "outside";
  let prefixed = true;
  const open = (created: Draft) => {
    files.push(created);
    return created;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = withoutReturn(lines[index]!);
    const next = withoutReturn(lines[index + 1] ?? "");
    const binary = /^Binary files (.+) and (.+) differ$/.exec(line);
    if (/^diff --(?:cc|combined) /.test(line)) return null;
    if (line.startsWith("diff --git ")) {
      const rest = line.slice("diff --git ".length);
      prefixed = gitLineUsesPrefixes(rest);
      const names = gitNames(rest, prefixed);
      file = open(draft(names?.[1] ?? "", names?.[0]));
      section = "header";
    } else if (line.startsWith("--- ") && next.startsWith("+++ ")) {
      if (section !== "header" || file === null) {
        file = open(draft(""));
        prefixed = headersUsePrefixes(line, next);
      }
      nameFile(file, headerName(line, prefixed), headerName(next, prefixed));
      file.needsHunk = true;
      section = "header";
      index++;
    } else if (line.startsWith("@@")) {
      const header = HUNK.exec(line);
      if (header === null) {
        if (section !== "outside") return null;
        continue;
      }
      if (file === null) return null;
      const end = readHunk(file, lines, index, header, truncated);
      if (end === null) return null;
      index = end;
      section = "body";
    } else if (binary) {
      if (section !== "header" || file === null) {
        file = open(draft(""));
        nameFile(
          file,
          headerName(`--- ${binary[1]}`),
          headerName(`+++ ${binary[2]}`),
        );
      }
      file.binary = true;
      file = null;
      section = "outside";
    } else if (line === "-- " || line === "--") {
      file = null;
      section = "outside";
    } else if (section === "header" && file !== null) {
      if (line === "GIT binary patch") {
        file.binary = true;
        file = null;
        section = "outside";
      } else if (line === "") section = "outside";
      else if (!readExtendedHeader(file, line)) {
        if (truncated && index === lines.length - 1) break;
        return null;
      }
    } else if (section === "body") {
      if (/^[ +-]/.test(line)) return null;
      section = "outside";
    }
  }
  const last = files.at(-1);
  if (
    truncated && files.length > 1 && last?.lines.length === 0 && !last.binary
  ) files.pop();
  else if (truncated && last !== undefined) last.partial = true;
  const broken = files.some((entry) =>
    entry.path === "" ||
    (!truncated && entry.needsHunk && entry.lines.length === 0)
  );
  if (files.length === 0 || broken) return null;
  return files;
}
