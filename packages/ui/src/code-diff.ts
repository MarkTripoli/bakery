export type DiffLineKind = "added" | "removed" | "context" | "hunk" | "note";

export type DiffLine = {
  readonly kind: DiffLineKind;
  readonly sign: string;
  readonly text: string;
};

export type DiffFile = {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly DiffLine[];
};

const HEADER_LINE =
  /^(index |old mode |new mode |deleted file mode |new file mode |similarity index |rename from |rename to |copy from |copy to |Binary files )/;

function pathOf(header: string): string {
  const name = header.slice(4).split("\t")[0] ?? "";
  if (name === "/dev/null") return "";
  return name.replace(/^[ab]\//, "");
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
    if (!inHunk && HEADER_LINE.test(line)) continue;
    const file = held.file ?? open("");
    if (line.startsWith("@@")) {
      inHunk = true;
      file.lines.push({ kind: "hunk", sign: "", text: line });
    } else if (line.startsWith("+")) {
      inHunk = true;
      file.added++;
      file.lines.push({ kind: "added", sign: "+", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      inHunk = true;
      file.removed++;
      file.lines.push({ kind: "removed", sign: "\u2212", text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      inHunk = true;
      file.lines.push({ kind: "context", sign: "\u00a0", text: line.slice(1) });
    } else if (line.startsWith("\\")) {
      file.lines.push({ kind: "note", sign: "", text: line });
    } else if (line !== "") {
      file.lines.push({ kind: "context", sign: "", text: line });
    }
  }
  return files;
}
