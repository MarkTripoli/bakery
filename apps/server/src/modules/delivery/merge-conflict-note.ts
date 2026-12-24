import type { PgTransactionClient } from "../../platform/database.ts";

export type MergeConflict = Readonly<{
  files: readonly string[];
  omitted: number;
}>;

const HEADING = "## Merge conflict with the target branch";
const CLOSING =
  "Someone must resolve the conflict before this pull request can be merged.";
const BODY_MAX = 65_536;
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function mergeConflictOf(output: unknown): MergeConflict {
  const { conflictingFiles, omittedConflictingFiles } =
    (output ?? {}) as Record<string, unknown>;
  return {
    files: Array.isArray(conflictingFiles)
      ? conflictingFiles.filter((file) => typeof file === "string")
      : [],
    omitted: typeof omittedConflictingFiles === "number"
      ? omittedConflictingFiles
      : 0,
  };
}

export async function readRunMergeConflict(
  transaction: PgTransactionClient,
  organizationId: string,
  runId: string,
): Promise<MergeConflict | null> {
  const found = await transaction.query<{ output: unknown }>(
    `select step.output
       from bakery.run_steps step
       join bakery.jobs job
         on job.organization_id = step.organization_id
        and job.run_step_id = step.id
      where step.organization_id = $1 and step.run_id = $2
        and job.action = 'delivery.merge_target'
        and step.status = 'completed'
      order by step.iteration desc, step.position desc
      limit 1`,
    [organizationId, runId],
  );
  const step = found.rows[0];
  return step === undefined ? null : mergeConflictOf(step.output);
}

function escapedCodePoint(character: string): string {
  return `\\u{${character.codePointAt(0)!.toString(16)}}`;
}

function codeSpan(path: string): string {
  const printable = path.replace(UNPRINTABLE, escapedCodePoint);
  const longestRun = Math.max(
    0,
    ...(printable.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longestRun + 1);
  const padding = /^[` ]|[` ]$/.test(printable) ? " " : "";
  return `${fence}${padding}${printable}${padding}${fence}`;
}

export function mergeConflictSection(conflict: MergeConflict | null): string {
  if (conflict === null || conflict.files.length === 0) return "";
  const { files, omitted } = conflict;
  return [
    HEADING,
    "",
    `The target branch could not be merged into this change. ${
      omitted === 0
        ? "These files conflict:"
        : "These are some of the conflicting files:"
    }`,
    "",
    ...files.map((file) => `- ${codeSpan(file)}`),
    ...(omitted === 0
      ? []
      : [`- and ${omitted} more that are not listed here`]),
    "",
    CLOSING,
  ].join("\n");
}

function withoutMergeConflictSection(body: string): string {
  const lines = body.split("\n");
  const trimmed = lines.map((line) => line.trimEnd());
  const start = trimmed.indexOf(HEADING);
  const end = trimmed.indexOf(CLOSING, start + 1);
  if (start === -1 || end === -1) return body;
  return [
    lines.slice(0, start).join("\n").trimEnd(),
    lines.slice(end + 1).join("\n").trim(),
  ].filter((part) => part !== "").join("\n\n");
}

export function withMergeConflictSection(
  body: string,
  section: string,
): string {
  const rest = withoutMergeConflictSection(body);
  if (section === "") return rest;
  const kept = rest.slice(0, BODY_MAX - section.length - 3).trimEnd();
  return kept === "" ? `${section}\n` : `${kept}\n\n${section}\n`;
}
