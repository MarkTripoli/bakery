import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReviewerFinding } from "./review-report.ts";

export type AddedComment = { readonly file: string; readonly line: number };

const MARKDOWN_FILE = /\.mdx?$/i;
const SQL_FILE = /\.sql$/i;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const LICENSE_TEXT = /copyright|licen[sc]e|SPDX-License-Identifier/i;
const LICENSE_HEADER_LINES = 20;
const TOOL_DIRECTIVE =
  /^(?:\/\/\s*@[A-Za-z][\w-]*(?:\s|$)|\/\/\s*(?:lane-stacks:\s*exempt|deno-lint-ignore|eslint-disable|eslint-enable|prettier-ignore|biome-ignore)\b|\/\/\/\s*<reference\b)/;
const BLOCK_OPENERS = ["{/*", "/*"] as const;
const HASH_COMMENT_FILE =
  /(?:\.(?:sh|bash|zsh|py|pyi|rb|ya?ml|toml|tf|r)|(?:^|\/)(?:Dockerfile|Containerfile)(?:\.[\w.-]+)?|\.(?:dockerfile|containerfile))$/i;
const SLASH_STAR_FILE =
  /\.(?:[cm]?[jt]sx?|css|scss|sass|less|java|kt|kts|scala|swift|go|rs|c|cc|cpp|cxx|h|hpp|cs|php|dart|sql)$/i;
const HASH_DIRECTIVE =
  /^#(?:!|\s*(?:shellcheck\b|noqa\b|type:|syntax=|escape=|check=|pylint:|pyright:|mypy:|fmt:\s*(?:on|off|skip)\b|isort:|yaml-language-server:|-\*-))/i;
const ASTERISK_CODE_REST = /^[\d([]|[;{},)=]$/;

function hashCommentStart(text: string): number {
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== null) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character !== "#") continue;
    if (index === 0 || /\s/.test(text[index - 1]!)) return index;
  }
  return -1;
}

function isHashComment(text: string): boolean {
  const start = hashCommentStart(text);
  return start >= 0 && !HASH_DIRECTIVE.test(text.slice(start));
}

function isStrayBlockLine(text: string): boolean {
  if (text === "*" || text.startsWith("*/")) return true;
  if (!text.startsWith("* ")) return false;
  return !ASTERISK_CODE_REST.test(text.slice(2).trim());
}

type Block = { readonly start: number; lines: number[]; license: boolean };

function openingOf(text: string): string | undefined {
  return BLOCK_OPENERS.find((opener) => text.startsWith(opener));
}

function closesBlock(text: string): boolean {
  return text.includes("*/");
}

function opensBlockLeftOpen(text: string, opener: string): boolean {
  return !closesBlock(text.slice(opener.length));
}

export function findAddedComments(diff: string): AddedComment[] {
  const found: AddedComment[] = [];
  let file: string | null = null;
  let skipFile = false;
  let sql = false;
  let hash = false;
  let slashStar = false;
  let next = 0;
  let block: Block | null = null;
  let inHunk = false;

  const closeBlock = () => {
    if (block !== null && !block.license && !skipFile) {
      for (const line of block.lines) found.push({ file: file!, line });
    }
    block = null;
  };

  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      closeBlock();
      file = null;
      inHunk = false;
      continue;
    }
    if (!inHunk && raw.startsWith("+++ ")) {
      const target = raw.slice(4).trim();
      file = target === "/dev/null" ? null : target.replace(/^b\//, "");
      skipFile = file === null || MARKDOWN_FILE.test(file);
      sql = file !== null && SQL_FILE.test(file);
      hash = file !== null && HASH_COMMENT_FILE.test(file);
      slashStar = file !== null && SLASH_STAR_FILE.test(file);
      continue;
    }
    const header = HUNK_HEADER.exec(raw);
    if (header !== null) {
      closeBlock();
      inHunk = true;
      next = Number(header[1]);
      continue;
    }
    if (!inHunk || file === null || raw.startsWith("\\")) continue;
    const marker = raw[0];
    if (marker === "-") continue;
    if (marker !== "+" && marker !== " ") {
      inHunk = false;
      continue;
    }
    const line = next;
    next += 1;
    const text = raw.slice(1).trim();
    const added = marker === "+";

    if (hash) {
      if (added && !skipFile && isHashComment(text)) {
        if (!(LICENSE_TEXT.test(text) && line <= LICENSE_HEADER_LINES)) {
          found.push({ file, line });
        }
      }
      continue;
    }
    if (block !== null) {
      if (added) block.lines.push(line);
      if (LICENSE_TEXT.test(text) && block.start <= LICENSE_HEADER_LINES) {
        block.license = true;
      }
      if (closesBlock(text)) closeBlock();
      continue;
    }
    const opener = openingOf(text);
    if (opener !== undefined && opensBlockLeftOpen(text, opener)) {
      block = {
        start: line,
        lines: added ? [line] : [],
        license: LICENSE_TEXT.test(text) && line <= LICENSE_HEADER_LINES,
      };
      continue;
    }
    if (!added || skipFile) continue;
    const comment = opener !== undefined || text.startsWith("//") ||
      (sql && text.startsWith("--")) ||
      (slashStar && isStrayBlockLine(text));
    if (!comment) continue;
    if (TOOL_DIRECTIVE.test(text)) continue;
    if (LICENSE_TEXT.test(text) && line <= LICENSE_HEADER_LINES) continue;
    found.push({ file, line });
  }
  closeBlock();
  return found.sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1
  );
}

export const COMMENT_FINDING_CATEGORY = "repository-rules";
export const COMMENT_FINDING_TITLE = "Added code comment";
const COMMENT_FINDING_FILES_MAX = 20;
const COMMENT_FINDING_DETAIL_MAX = 500;

export function commentFindings(
  comments: readonly AddedComment[],
): ReviewerFinding[] {
  const byFile = new Map<string, number[]>();
  for (const { file, line } of comments) {
    byFile.set(file, [...byFile.get(file) ?? [], line]);
  }
  return [...byFile].slice(0, COMMENT_FINDING_FILES_MAX).map(
    ([file, lines]): ReviewerFinding => {
      const prefix =
        "The repository forbids code comments but this diff adds comment lines at: ";
      const suffix = ". Delete them and make the code say it.";
      const room = COMMENT_FINDING_DETAIL_MAX - prefix.length - suffix.length;
      let listed = lines.join(", ");
      if (listed.length > room) {
        listed = `${listed.slice(0, room - 6).replace(/,?\s*\d*$/, "")}, ...`;
      }
      return {
        severity: "major",
        category: COMMENT_FINDING_CATEGORY,
        title: COMMENT_FINDING_TITLE,
        path: file,
        line: lines[0]!,
        detail: `${prefix}${listed}${suffix}`,
      };
    },
  );
}

export function formatAddedComments(comments: readonly AddedComment[]): string {
  return comments.map(({ file, line }) => `${file}:${line}`).join("\n");
}

const NO_COMMENTS_RULE =
  /\bno\s+(?:inline\s+|code\s+)?comments?\b|\bforbids?\s+(?:code\s+)?comments?\b/i;
const RULE_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export async function repositoryForbidsComments(
  worktree: string,
): Promise<boolean> {
  for (const name of RULE_FILES) {
    try {
      if (NO_COMMENTS_RULE.test(await readFile(join(worktree, name), "utf8"))) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

export const COMMENT_RULE_NOTICE =
  "This repository forbids code comments. Add no comment lines: no `//`, `/* */` or `#` comments, no `/** */` doc comments, no JSX `{/* */}` and no SQL `--` comments. Make the code say it through names, small functions, types and tests, and delete any comment on a line you edit. Only shebangs, license headers and tool directives such as `// @ts-expect-error <reason>`, `// @vitest-environment`, `# shellcheck` or `# noqa` are allowed. Bakery checks the diff and fails it for each added comment line.";

export async function withCommentRule(
  prompt: string,
  worktree: string,
): Promise<string> {
  return await repositoryForbidsComments(worktree)
    ? `${prompt}\n\n${COMMENT_RULE_NOTICE}`
    : prompt;
}
