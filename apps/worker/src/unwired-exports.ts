import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReviewerFinding } from "./review-report.ts";

export type AddedExport = {
  readonly file: string;
  readonly symbol: string;
  readonly line: number;
};

export const UNWIRED_EXPORT_CATEGORY = "unwired-export";
export const UNWIRED_EXPORT_TITLE = "Added export has no caller";
const UNWIRED_EXPORTS_PER_FILE_MAX = 10;
const UNWIRED_EXPORT_DETAIL_MAX = 500;
const SCANNED_FILES_MAX = 5_000;
const SCANNED_FILE_BYTES_MAX = 1_000_000;
const SKIPPED_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
]);

const SOURCE_FILE = /\.(?:[cm]?[jt]s|tsx|jsx)$/i;
const TEST_FILE =
  /(?:^|\/)(?:tests?|__tests__|e2e)\/|[._-](?:test|spec)\.[cm]?[jt]sx?$/i;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const EXPORT_DECLARATION =
  /^export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const\s+enum|const|let|var|class|abstract\s+class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/;
const EXPORT_LIST = /^export\s*(?:type\s*)?\{([^}]*)\}\s*;?\s*$/;
const EXPORT_LIST_LINE = /^\s*export\s*(?:type\s*)?\{[^}]*\}/;

function isScannableSource(path: string): boolean {
  return SOURCE_FILE.test(path) && !TEST_FILE.test(path);
}

function exportedNames(text: string): string[] {
  const declared = EXPORT_DECLARATION.exec(text);
  if (declared !== null) return [declared[1]!];
  const listed = EXPORT_LIST.exec(text);
  if (listed === null) return [];
  return listed[1]!.split(",").map((entry) => {
    const parts = entry.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
    return parts[parts.length - 1]!.trim();
  }).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== "default");
}

export function findAddedExports(diff: string): AddedExport[] {
  const found: AddedExport[] = [];
  let file: string | null = null;
  let added: AddedExport[] = [];
  let removed = new Set<string>();
  let next = 0;
  let inHunk = false;

  const closeFile = () => {
    for (const entry of added) {
      if (!removed.has(entry.symbol)) found.push(entry);
    }
    added = [];
    removed = new Set();
  };

  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      closeFile();
      file = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && raw.startsWith("+++ ")) {
      const target = raw.slice(4).trim();
      file = target === "/dev/null" ? null : target.replace(/^b\//, "");
      if (file !== null && !isScannableSource(file)) file = null;
      continue;
    }
    const header = HUNK_HEADER.exec(raw);
    if (header !== null) {
      inHunk = true;
      next = Number(header[1]);
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    const marker = raw[0];
    if (marker === "-") {
      for (const symbol of exportedNames(raw.slice(1).trim())) {
        removed.add(symbol);
      }
      continue;
    }
    if (marker !== "+" && marker !== " ") {
      inHunk = false;
      continue;
    }
    const line = next;
    next += 1;
    if (marker !== "+" || file === null) continue;
    for (const symbol of exportedNames(raw.slice(1).trim())) {
      added.push({ file, symbol, line });
    }
  }
  closeFile();
  return found;
}

async function sourceFilesUnder(root: string): Promise<string[]> {
  const files: string[] = [];
  const pending = [""];
  while (pending.length > 0 && files.length < SCANNED_FILES_MAX) {
    const directory = pending.pop()!;
    let entries;
    try {
      entries = await readdir(join(root, directory), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) pending.push(path);
      } else if (entry.isFile() && isScannableSource(path)) {
        files.push(path);
      }
    }
  }
  return files;
}

async function readSource(root: string, path: string): Promise<string> {
  try {
    const text = await readFile(join(root, path), "utf8");
    return text.length > SCANNED_FILE_BYTES_MAX ? "" : text;
  } catch {
    return "";
  }
}

function wordPattern(symbol: string): RegExp {
  return new RegExp(
    `(?<![\\w$])${symbol.replace(/\$/g, "\\$")}(?![\\w$])`,
    "g",
  );
}

function withoutExportLists(text: string): string {
  return text.split("\n").filter((line) => !EXPORT_LIST_LINE.test(line)).join(
    "\n",
  );
}

export async function unwiredExports(
  worktree: string,
  added: readonly AddedExport[],
): Promise<AddedExport[]> {
  if (added.length === 0) return [];
  const sources = new Map<string, string>();
  for (const path of await sourceFilesUnder(worktree)) {
    sources.set(path, await readSource(worktree, path));
  }
  return added.filter(({ file, symbol }) => {
    const pattern = wordPattern(symbol);
    for (const [path, text] of sources) {
      const body = path === file ? withoutExportLists(text) : text;
      const uses = (body.match(pattern) ?? []).length;
      if (path === file ? uses >= 2 : uses >= 1) return false;
    }
    return true;
  });
}

export function unwiredExportFindings(
  unwired: readonly AddedExport[],
): ReviewerFinding[] {
  const perFile = new Map<string, number>();
  const findings: ReviewerFinding[] = [];
  for (const { file, symbol, line } of unwired) {
    const count = perFile.get(file) ?? 0;
    if (count >= UNWIRED_EXPORTS_PER_FILE_MAX) continue;
    perFile.set(file, count + 1);
    findings.push({
      severity: "blocker",
      category: UNWIRED_EXPORT_CATEGORY,
      title: UNWIRED_EXPORT_TITLE,
      path: file,
      line,
      detail:
        `${file} exports ${symbol}, which nothing in the change imports or calls. Wire it into the code path that needs it, or delete it.`
          .slice(0, UNWIRED_EXPORT_DETAIL_MAX),
    });
  }
  return findings;
}

export async function unwiredExportFindingsFor(
  worktree: string,
  diff: string,
): Promise<ReviewerFinding[]> {
  return unwiredExportFindings(
    await unwiredExports(worktree, findAddedExports(diff)),
  );
}
