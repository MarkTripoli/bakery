import {
  carriageReturnsAreTransport,
  DIFF_HEADER_LINE,
  DIFF_SIGNS,
  type DiffFile,
  type DiffLine,
  type DiffReviewLine,
  diffSideName,
  parseDiff,
  withoutTransportReturns,
} from "./code-diff.ts";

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
