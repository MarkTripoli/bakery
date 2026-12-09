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

const INVISIBLE_CHARACTER = /[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c\r]/g;

export function markInvisible(text: string): string {
  return text.replace(
    INVISIBLE_CHARACTER,
    (character) =>
      character === "\r"
        ? "\u240d"
        : `<U+${
          character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")
        }>`,
  );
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
