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
  /(?![\t\n])\p{Cc}|(?!\u200c|\u200d)\p{Cf}|\u034f|\u17b4|\u17b5|[\u2028\u2029\u115f\u1160\u180e\u206a-\u206f\u3164\uffa0\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]|[\u{e0100}-\u{e01ef}]|(?<![\p{Extended_Pictographic}\p{Script=Han}0-9#*])[\ufe00-\ufe0f]|(?<=\p{Script=Han})[\ufe03-\ufe0f]|(?<=[0-9#*])(?!\ufe0f\u20e3)[\ufe00-\ufe0f]|(?<![\p{scx=Arab}\p{scx=Syrc}\p{scx=Mong}\p{scx=Nkoo}\p{scx=Adlm}\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}\p{scx=Sinh}\p{scx=Khmr}\p{scx=Mymr}\p{Extended_Pictographic}\p{Emoji_Modifier}])(?<!\p{Extended_Pictographic}[\ufe00-\ufe0f])(?:\u200c|\u200d)|(?:\u200c|\u200d)(?![\p{scx=Arab}\p{scx=Syrc}\p{scx=Mong}\p{scx=Nkoo}\p{scx=Adlm}\p{scx=Deva}\p{scx=Beng}\p{scx=Guru}\p{scx=Gujr}\p{scx=Orya}\p{scx=Taml}\p{scx=Telu}\p{scx=Knda}\p{scx=Mlym}\p{scx=Sinh}\p{scx=Khmr}\p{scx=Mymr}\p{Extended_Pictographic}])/gu;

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
