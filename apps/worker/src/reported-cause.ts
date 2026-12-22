import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ContextDocument } from "./context-document.ts";
import type { ReviewerFinding } from "./review-report.ts";

export const UNFIXED_CAUSE_CATEGORY = "reported-cause";
export const UNFIXED_CAUSE_TITLE = "Reported cause left unfixed";
export const UNFIXED_CAUSE_SEVERITY = "major";

const CAUSE_WORD = /\b(?:root\s+)?caus(?:e|es|ed|ing)\b/i;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const SENTENCE_END = /(?<=[.!?])\s+/;
const PATH_TOKEN = /(?<![\w/.:@-])(?:\.\/)?([\w.@-]+(?:\/[\w.@-]+)+)\/?/g;
const WORKSPACE_ROOTS: ReadonlySet<string> = new Set([
  "apps",
  "packages",
  "services",
  "libs",
  "crates",
  "modules",
  "plugins",
]);
const BRIEF_INPUT = /brief/i;
const DIFF_HEADER = /^diff --git a\/(.+?) b\/(.+)$/;
const FILE_MARKER = /^(?:---|\+\+\+) (?:a|b)\/(.+)$/;
const RENAME_MARKER = /^rename (?:from|to) (.+)$/;
const FINDING_PATH_MAX = 200;
const FINDING_DETAIL_MAX = 500;
const LISTED_AREAS_MAX = 4;

function causeTextOf(brief: string): string[] {
  const causeText: string[] = [];
  let inCauseSection = false;
  for (const line of brief.split("\n")) {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      inCauseSection = CAUSE_WORD.test(heading[1]!);
      continue;
    }
    if (inCauseSection) {
      causeText.push(line);
      continue;
    }
    for (const sentence of line.split(SENTENCE_END)) {
      if (CAUSE_WORD.test(sentence)) causeText.push(sentence);
    }
  }
  return causeText;
}

function pathsIn(text: string): string[] {
  return [...text.matchAll(PATH_TOKEN)].map((match) =>
    match[1]!.replace(/\.+$/, "")
  ).filter((path) => path.length > 0 && !path.split("/").includes(".."));
}

export function reportedCausePaths(
  brief: string,
  topLevelEntries: ReadonlySet<string>,
): string[] {
  const paths = causeTextOf(brief).flatMap(pathsIn).filter((path) =>
    topLevelEntries.has(path.split("/")[0]!)
  );
  return [...new Set(paths)];
}

export function areaOf(path: string): string {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  return segments.length >= 2 && WORKSPACE_ROOTS.has(segments[0]!)
    ? `${segments[0]}/${segments[1]}`
    : segments[0] ?? path;
}

export function changedFilesOf(diff: string): string[] {
  const files = new Set<string>();
  let inHunk = false;
  for (const line of diff.split("\n")) {
    const header = DIFF_HEADER.exec(line);
    if (header !== null) {
      inHunk = false;
      files.add(header[1]!);
      files.add(header[2]!);
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (inHunk) continue;
    const marker = FILE_MARKER.exec(line) ?? RENAME_MARKER.exec(line);
    if (marker !== null) files.add(marker[1]!.trim());
  }
  return [...files];
}

function touches(area: string, files: readonly string[]): boolean {
  return files.some((file) => file === area || file.startsWith(`${area}/`));
}

function listed(items: readonly string[]): string {
  const shown = items.slice(0, LISTED_AREAS_MAX).join(", ");
  return items.length > LISTED_AREAS_MAX ? `${shown}, ...` : shown;
}

function unfixedCauseDetail(
  causeAreas: readonly string[],
  changedAreas: readonly string[],
): string {
  const detail = `The brief reports the cause in ${
    listed(causeAreas)
  }, but the change touches none of it and changes only ${
    listed(changedAreas)
  }, so the reported cause stays unfixed. Fix the cause where the brief reports it, or change the brief if the cause is elsewhere.`;
  return detail.length <= FINDING_DETAIL_MAX
    ? detail
    : "The brief reports a cause in files this change does not touch, so the reported cause stays unfixed. Fix the cause where the brief reports it, or change the brief if the cause is elsewhere.";
}

export function unfixedCauseFindings(input: {
  readonly briefs: readonly string[];
  readonly diff: string;
  readonly diffTruncated: boolean;
  readonly topLevelEntries: ReadonlySet<string>;
}): ReviewerFinding[] {
  if (input.diffTruncated) return [];
  const changed = changedFilesOf(input.diff);
  if (changed.length === 0) return [];
  const causePaths = [
    ...new Set(
      input.briefs.flatMap((brief) =>
        reportedCausePaths(brief, input.topLevelEntries)
      ),
    ),
  ];
  if (causePaths.length === 0) return [];
  const causeAreas = [...new Set(causePaths.map(areaOf))];
  if (causeAreas.some((area) => touches(area, changed))) return [];
  const changedAreas = [...new Set(changed.map(areaOf))];
  const firstPath = causePaths[0]!;
  return [{
    severity: UNFIXED_CAUSE_SEVERITY,
    category: UNFIXED_CAUSE_CATEGORY,
    title: UNFIXED_CAUSE_TITLE,
    path: firstPath.length <= FINDING_PATH_MAX
      ? firstPath
      : areaOf(firstPath).slice(0, FINDING_PATH_MAX),
    line: null,
    detail: unfixedCauseDetail(causeAreas, changedAreas),
  }];
}

async function readableText(path: string): Promise<string[]> {
  try {
    return [await readFile(path, "utf8")];
  } catch {
    return [];
  }
}

export async function readBriefs(
  contextDir: string | undefined,
  document: ContextDocument | undefined,
): Promise<string[]> {
  if (contextDir === undefined || document === undefined) return [];
  const briefInputs = document.inputs.filter(({ slot, kind }) =>
    BRIEF_INPUT.test(slot) || (kind !== undefined && kind !== null &&
      BRIEF_INPUT.test(kind))
  );
  const briefs = await Promise.all(
    briefInputs.map(({ path }) => readableText(join(contextDir, path))),
  );
  return briefs.flat();
}

export async function topLevelEntriesOf(
  worktree: string,
): Promise<ReadonlySet<string>> {
  try {
    return new Set(await readdir(worktree));
  } catch {
    return new Set();
  }
}
