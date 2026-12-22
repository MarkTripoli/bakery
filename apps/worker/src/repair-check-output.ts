import {
  CHECK_EVIDENCE_SCHEMA,
  FAILED_CHECK_EVIDENCE_SLOT_PREFIX,
} from "../../../packages/contracts/src/check-evidence.ts";
import { attemptProofOf } from "./client.ts";
import { inputBytes, servedBytes } from "./context-seed.ts";
import type { RepairRequest } from "./harness-common.ts";
import type { ReadAttemptContext } from "./harness-context.ts";
import type { JobAssignment } from "./types.ts";

export const REPAIR_CHECK_OUTPUT_MAX_CHARS = 4_000;
export const REPAIR_CHECK_OUTPUT_TOTAL_MAX_CHARS = 24_000;

const ANSI_ESCAPE = new RegExp(
  String
    .raw`\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])`,
  "g",
);
const UNPRINTABLE = /[\p{Cc}\p{Cf}]/gu;
const KEPT_CONTROL = new Set(["\n", "\t"]);
const TRUNCATION_MARKER = "[earlier output cut]\n";

export function plainCheckOutput(text: string): string {
  return text.replace(ANSI_ESCAPE, "").replace(/\r\n?/g, "\n").replace(
    UNPRINTABLE,
    (character) => KEPT_CONTROL.has(character) ? character : "",
  ).toWellFormed();
}

const FAILURE_DIGEST_HEADING = "[failing tests]\n";
const FAILURE_BLOCK_MAX_CHARS = 700;
const FAILURE_DIGEST_MAX_CHARS = 2_000;
const NODE_TEST_LOCATION = /^test at \S+$/;
const NODE_TEST_FAILURE = /^✖ (?!failing tests:).+$/;
const FAILED_FILE_LINE = /^failed file: \S+/;
const DENO_ERROR_HEADER = /^.+ => \S+:\d+:\d+$/;
const DENO_FAILED_LINE = /^.+ \.\.\. FAILED\b/;
const DENO_ERROR_LINE = /^error: \S/;
const DENO_SECTION_HEADING = /^ [A-Z]+ $/;
const DENO_ERROR_BODY_MAX_LINES = 30;
const STACK_FRAME = /^\s+at /;
const INDENTED = /^\s+\S/;

function clipped(text: string, maxChars: number): string {
  return text.length <= maxChars
    ? text
    : `${text.slice(0, Math.max(0, maxChars - 1))}…`.toWellFormed();
}

function nextNonBlank(
  lines: readonly string[],
  from: number,
): string | undefined {
  for (let index = from; index < lines.length; index += 1) {
    if (lines[index]!.trim() !== "") return lines[index];
  }
  return undefined;
}

function detailLines(lines: readonly string[], from: number): string[] {
  const detail: string[] = [];
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.trim() === "") {
      const next = nextNonBlank(lines, index + 1);
      if (next === undefined || !INDENTED.test(next)) break;
      detail.push(line);
      continue;
    }
    if (!INDENTED.test(line)) break;
    detail.push(line);
    if (STACK_FRAME.test(line)) break;
  }
  return detail;
}

function denoDetailLines(lines: readonly string[], from: number): string[] {
  const first = lines[from];
  if (first === undefined || !DENO_ERROR_LINE.test(first)) {
    return detailLines(lines, from);
  }
  return [first, ...denoErrorBody(lines, from + 1)];
}

function denoErrorBody(lines: readonly string[], from: number): string[] {
  const body: string[] = [];
  for (
    let index = from;
    index < lines.length && body.length < DENO_ERROR_BODY_MAX_LINES;
    index += 1
  ) {
    const line = lines[index]!;
    if (DENO_ERROR_HEADER.test(line) || DENO_SECTION_HEADING.test(line)) break;
    body.push(line);
    if (STACK_FRAME.test(line)) break;
  }
  return body;
}

export function failingTestDigest(
  text: string,
  maxChars: number = FAILURE_DIGEST_MAX_CHARS,
): string {
  const lines = plainCheckOutput(text).split("\n");
  const blocks: string[] = [];
  const failedFiles: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (FAILED_FILE_LINE.test(line)) {
      failedFiles.push(line);
      continue;
    }
    if (NODE_TEST_LOCATION.test(line)) {
      const name = lines[index + 1];
      if (name === undefined || !NODE_TEST_FAILURE.test(name)) continue;
      const head = [line, name, ...detailLines(lines, index + 2)];
      blocks.push(head.join("\n"));
      continue;
    }
    if (DENO_ERROR_HEADER.test(line) || DENO_FAILED_LINE.test(line)) {
      const head = [line, ...denoDetailLines(lines, index + 1)];
      blocks.push(head.join("\n"));
    }
  }
  const seen = new Set<string>();
  const parts = [...blocks, ...new Set(failedFiles)]
    .filter((part) => !seen.has(part) && seen.add(part))
    .map((part) => clipped(part, FAILURE_BLOCK_MAX_CHARS));
  if (parts.length === 0) return "";
  return clipped(parts.join("\n"), maxChars);
}

function tailOf(joined: string, maxChars: number): string {
  if (joined.length <= maxChars) return joined;
  const room = Math.max(0, maxChars - TRUNCATION_MARKER.length);
  const tail = room === 0 ? "" : joined.slice(joined.length - room);
  const lineStart = tail.indexOf("\n");
  const cut = lineStart >= 0 && lineStart < tail.length / 2
    ? tail.slice(lineStart + 1)
    : tail;
  return `${TRUNCATION_MARKER}${cut}`;
}

export function checkOutputTail(
  stdout: string,
  stderr: string,
  maxChars: number,
): string {
  const parts = [
    ["stdout", plainCheckOutput(stdout).trimEnd()],
    ["stderr", plainCheckOutput(stderr).trimEnd()],
  ].filter(([, text]) => text !== "");
  const joined = parts.map(([name, text]) => `[${name}]\n${text}`).join(
    "\n",
  );
  if (joined.length <= maxChars) return joined;
  const digestRoom = Math.min(
    FAILURE_DIGEST_MAX_CHARS,
    Math.floor(maxChars / 2) - FAILURE_DIGEST_HEADING.length - 1,
  );
  const digest = digestRoom > 0 ? failingTestDigest(joined, digestRoom) : "";
  if (digest === "") return tailOf(joined, maxChars).toWellFormed();
  const head = `${FAILURE_DIGEST_HEADING}${digest}\n`;
  return `${head}${tailOf(joined, maxChars - head.length)}`.toWellFormed();
}

export type CheckEvidence = Readonly<
  { checkId: string; stdout: string; stderr: string }
>;

export function readCheckEvidence(bytes: Uint8Array): CheckEvidence | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const { schema, checkId, stdout, stderr } = parsed as Record<
    string,
    unknown
  >;
  if (
    schema !== CHECK_EVIDENCE_SCHEMA || typeof checkId !== "string" ||
    typeof stdout !== "string" || typeof stderr !== "string"
  ) return null;
  return { checkId, stdout, stderr };
}

async function pinnedCheckEvidence(
  assignment: JobAssignment,
  read: ReadAttemptContext,
): Promise<readonly CheckEvidence[]> {
  const pins = (assignment.contextInputs ?? []).filter((pin) =>
    pin.entryKind !== "folder" &&
    pin.slot.startsWith(FAILED_CHECK_EVIDENCE_SLOT_PREFIX)
  );
  const proof = attemptProofOf(assignment);
  if (pins.length === 0 || proof === null) return [];
  const served = new Map(
    servedBytes(await read(assignment.attemptId, proof)).map((item) =>
      [item.digest, item] as const
    ),
  );
  const found: CheckEvidence[] = [];
  for (const pin of pins) {
    const item = served.get(pin.digest);
    if (item === undefined) continue;
    const evidence = readCheckEvidence(await inputBytes(item));
    if (evidence !== null) found.push(evidence);
  }
  return found;
}

export async function withFailedCheckOutput(
  request: RepairRequest,
  assignment: JobAssignment,
  read: ReadAttemptContext | undefined,
): Promise<RepairRequest> {
  if (read === undefined || request.failedChecks.length === 0) return request;
  let evidence: readonly CheckEvidence[];
  try {
    evidence = await pinnedCheckEvidence(assignment, read);
  } catch {
    return request;
  }
  const byCheck = new Map(evidence.map((item) => [item.checkId, item]));
  const share = Math.min(
    REPAIR_CHECK_OUTPUT_MAX_CHARS,
    Math.floor(
      REPAIR_CHECK_OUTPUT_TOTAL_MAX_CHARS / request.failedChecks.length,
    ),
  );
  return {
    ...request,
    failedChecks: request.failedChecks.map((check) => {
      const found = byCheck.get(check.checkId);
      if (found === undefined) return check;
      const output = checkOutputTail(found.stdout, found.stderr, share);
      return output === "" ? check : { ...check, output };
    }),
  };
}
