import { isDiffMediaType } from "../artifact-media.ts";

export type PatchLine = Readonly<{
  kind: "added" | "removed" | "context" | "hunk" | "note";
  text: string;
  oldNumber?: number;
  newNumber?: number;
}>;

export type PatchFile = Readonly<{
  path: string;
  previousPath?: string;
  status: "modified" | "added" | "deleted" | "renamed" | "copied";
  binary: boolean;
  added: number;
  removed: number;
  lines: readonly PatchLine[];
}>;

type Draft = {
  path: string;
  previousPath?: string;
  status: PatchFile["status"];
  binary: boolean;
  added: number;
  removed: number;
  lines: PatchLine[];
  needsHunk: boolean;
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const IGNORED_HEADER =
  /^(index |old mode |new mode |similarity index |dissimilarity index )/;
const QUOTED_NAME = /^"(?:[^"\\]|\\.)*"/;
const ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
};

export function isPatchFile(mediaType: string, name: string): boolean {
  return isDiffMediaType(mediaType) || /\.(?:diff|patch)$/i.test(name);
}

function unquoted(name: string): string {
  if (!name.startsWith('"') || !name.endsWith('"')) return name;
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  for (const match of name.slice(1, -1).matchAll(/\\([0-7]{3}|.)|[^\\]+/g)) {
    const escape = match[1];
    if (escape?.length === 3) bytes.push(Number.parseInt(escape, 8));
    else {
      const plain = escape === undefined ? match[0] : ESCAPES[escape] ?? escape;
      bytes.push(...encoder.encode(plain));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function sideName(name: string): string {
  return unquoted(name).replace(/^[ab]\//, "");
}

function headerName(line: string): string | null {
  const name = line.slice(4).split("\t")[0]!;
  return name === "/dev/null" ? null : sideName(name);
}

function gitNames(rest: string): readonly [string, string] | null {
  const quoted = QUOTED_NAME.exec(rest)?.[0];
  if (quoted !== undefined) {
    return [sideName(quoted), sideName(rest.slice(quoted.length + 1))];
  }
  const splits = [...rest.matchAll(/ (?="?b\/)/g)].map((match) => {
    const before = sideName(rest.slice(0, match.index));
    const after = sideName(rest.slice(match.index + 1));
    return [before, after] as const;
  });
  return splits.find(([before, after]) => before === after) ?? splits[0] ??
    null;
}

function draft(path: string, previousPath?: string): Draft {
  return {
    path,
    previousPath,
    status: "modified",
    binary: false,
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
  file.lines.push({ kind: "hunk", text: lines[start]! });
  let index = start + 1;
  for (; index < lines.length; index++) {
    const line = lines[index]!;
    const sign = line[0] ?? " ";
    const text = line.slice(1);
    if (sign === "\\") {
      file.lines.push({ kind: "note", text: line });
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

function readExtendedHeader(file: Draft, line: string): boolean {
  const moved = /^(rename|copy) (from|to) (.*)$/.exec(line);
  if (moved) {
    file.status = moved[1] === "rename" ? "renamed" : "copied";
    if (moved[2] === "from") file.previousPath = unquoted(moved[3]!);
    else file.path = unquoted(moved[3]!);
  } else if (line.startsWith("new file mode ")) file.status = "added";
  else if (line.startsWith("deleted file mode ")) file.status = "deleted";
  else return IGNORED_HEADER.test(line);
  return true;
}

function nameFile(file: Draft, before: string | null, after: string | null) {
  file.path = after ?? before ?? "";
  if (before === null) file.status = "added";
  if (after === null) file.status = "deleted";
}

export function parsePatch(
  patch: string,
  truncated = false,
): readonly PatchFile[] | null {
  const lines = patch.split(/\r?\n/);
  if (truncated || lines.at(-1) === "") lines.pop();
  const files: Draft[] = [];
  let file: Draft | null = null;
  let section: "outside" | "header" | "body" = "outside";
  const open = (created: Draft) => {
    files.push(created);
    return created;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const next = lines[index + 1];
    const binary = /^Binary files (.+) and (.+) differ$/.exec(line);
    if (/^diff --(?:cc|combined) /.test(line)) return null;
    if (line.startsWith("diff --git ")) {
      const names = gitNames(line.slice("diff --git ".length));
      if (names === null) return null;
      file = open(draft(names[1], names[0]));
      section = "header";
    } else if (line.startsWith("--- ") && next?.startsWith("+++ ")) {
      if (section !== "header" || file === null) file = open(draft(""));
      nameFile(file, headerName(line), headerName(next));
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
    } else if (line === "-- ") {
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
  const broken = files.some((entry) =>
    entry.path === "" ||
    (!truncated && entry.needsHunk && entry.lines.length === 0)
  );
  if (files.length === 0 || broken) return null;
  return files;
}
