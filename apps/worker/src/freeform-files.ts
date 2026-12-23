import { lstat, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  DESIGN_FILE_EXTENSIONS,
  DESIGN_FILE_LIMITS,
  DESIGN_OUTPUT_FOLDER,
  type DesignFileRule,
  designFileRule,
} from "../../../packages/contracts/src/design-files.ts";
import {
  freeformToolsRenderMocks,
  freeformToolsWriteFiles,
} from "../../../packages/contracts/src/freeform-tools.ts";
import type { ArtifactRef } from "./client.ts";
import type { ExecutionOutcome } from "./executor.ts";
import { harnessFault, sha256Hex } from "./harness-common.ts";
import { NotPlainFileError, readPlainFile } from "./plain-file.ts";
import type { PublishArtifact } from "./task-brief.ts";
import type { JobAssignment } from "./types.ts";

export type FreeformFileAccess = Readonly<{
  writes: boolean;
  renders: boolean;
}>;

export type FreeformFile = Readonly<{
  relativePath: string;
  bytes: Uint8Array;
  rule: DesignFileRule;
}>;

export type FreeformFileLimits = Readonly<{
  maxFiles: number;
  maxFileBytes: number;
  maxStepBytes: number;
}>;

type Listed = Readonly<{ relativePath: string; size: number }>;

const MAX_ARTIFACT_NAME_LENGTH = 200;
const OUTPUT_FAULT_TITLE = "The step's files could not be published";

export function freeformFileAccess(
  tools: readonly string[],
): FreeformFileAccess {
  return {
    writes: freeformToolsWriteFiles(tools),
    renders: freeformToolsRenderMocks(tools),
  };
}

export function freeformOutputDirectory(attemptRoot: string): string {
  return join(attemptRoot, "work", DESIGN_OUTPUT_FOLDER);
}

export async function prepareFreeformOutput(
  attemptRoot: string,
): Promise<string> {
  const outDir = freeformOutputDirectory(attemptRoot);
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  return outDir;
}

export function freeformFilesPrompt(
  outDir: string,
  access: FreeformFileAccess,
  renderTool: string,
): string {
  const limits = DESIGN_FILE_LIMITS;
  const lines = [
    "",
    "",
    `You may create and edit files, but only inside ${outDir}, your ${DESIGN_OUTPUT_FOLDER}/ folder; subfolders are kept. It may lie outside your current directory, so always use its absolute path to write, render or read a file there. Writing anywhere else is refused.`,
    `When you finish, every file there is published with the run: .html as a mock, .png, .jpg and .webp as an image, .md as a design spec. Any other type of file is refused, so write only these (${
      DESIGN_FILE_EXTENSIONS.join(", ")
    }). At most ${limits.maxFiles} files, ${
      spokenSize(limits.maxFileBytes)
    } each and ${spokenSize(limits.maxStepBytes)} in all.`,
  ];
  if (access.renders) {
    lines.push(
      `To see an HTML mock, call the ${renderTool} tool with its absolute path inside ${outDir} and, if you need them, width and height (1440 by 900 when left out) and colorScheme light or dark. It names the PNG itself, <stem>-<width>x<height>-<scheme>.png beside the mock, and answers with its path; open the PNG at that returned path with Read and look at it. The page renders with no network and no scripts, so keep every mock self-contained.`,
    );
  }
  return lines.join("\n");
}

function spokenSize(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`;
}

function outputFault(code: string, detail: string): ExecutionOutcome {
  return harnessFault(code, detail, 422, false, OUTPUT_FAULT_TITLE);
}

const NOTHING_PUBLISHED = "Nothing from out/ was published.";

function tooManyFiles(limits: FreeformFileLimits): ExecutionOutcome {
  return outputFault(
    "FREEFORM_OUTPUT_TOO_MANY_FILES",
    `The step wrote more than ${limits.maxFiles} files in out/, and a step may publish at most ${limits.maxFiles}. ${NOTHING_PUBLISHED}`,
  );
}

function notPlainFile(relativePath: string): ExecutionOutcome {
  return outputFault(
    "FREEFORM_OUTPUT_PATH_REFUSED",
    `out/${relativePath} is not a plain file (it may be a link), so it cannot be published. Write real files inside out/ only. ${NOTHING_PUBLISHED}`,
  );
}

export function isFreeformFileFault<T>(
  value: readonly T[] | ExecutionOutcome,
): value is ExecutionOutcome {
  return !Array.isArray(value);
}

function isUnkeptCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code <= 0x1f || code === 0x7f || character === "\\";
}

function pathProblem(relativePath: string): string | undefined {
  const segments = relativePath.split("/");
  const unfit = segments.some((segment) =>
    segment.trim() === "" || segment !== segment.trim() ||
    [...segment].some(isUnkeptCharacter)
  );
  return unfit
    ? `out/${relativePath} has a name Bakery cannot keep: each part of the path must be visible text with no leading or trailing spaces.`
    : undefined;
}

async function folderEntries(path: string, root: boolean) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if (root && isMissing(error)) return [];
    throw error;
  }
}

async function listOutput(
  outDir: string,
  limits: FreeformFileLimits,
): Promise<readonly Listed[] | ExecutionOutcome> {
  const listed: Listed[] = [];
  const folders: string[] = [""];
  let visited = 0;
  while (folders.length > 0) {
    const folder = folders.pop() ?? "";
    const entries = await folderEntries(join(outDir, folder), folder === "");
    for (const entry of entries) {
      visited += 1;
      if (visited > limits.maxFiles * 8) return tooManyFiles(limits);
      const relativePath = folder === ""
        ? entry.name
        : `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        folders.push(relativePath);
        continue;
      }
      if (!entry.isFile()) return notPlainFile(relativePath);
      const info = await lstat(join(outDir, relativePath));
      listed.push({ relativePath, size: info.size });
      if (listed.length > limits.maxFiles) return tooManyFiles(limits);
    }
  }
  return listed.sort((a, b) =>
    a.relativePath < b.relativePath
      ? -1
      : a.relativePath > b.relativePath
      ? 1
      : 0
  );
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function fileTooLarge(
  file: Listed,
  limits: FreeformFileLimits,
): ExecutionOutcome {
  return outputFault(
    "FREEFORM_OUTPUT_FILE_TOO_LARGE",
    `out/${file.relativePath} is ${
      spokenSize(file.size)
    }, and a file may be at most ${
      spokenSize(limits.maxFileBytes)
    }. ${NOTHING_PUBLISHED}`,
  );
}

function stepTooLarge(
  total: number,
  limits: FreeformFileLimits,
): ExecutionOutcome {
  return outputFault(
    "FREEFORM_OUTPUT_TOO_LARGE",
    `The files in out/ add up to ${
      spokenSize(total)
    }, and a step may publish at most ${
      spokenSize(limits.maxStepBytes)
    } in all. ${NOTHING_PUBLISHED}`,
  );
}

function limitProblem(
  listed: readonly Listed[],
  limits: FreeformFileLimits,
): ExecutionOutcome | undefined {
  const large = listed.find((file) => file.size > limits.maxFileBytes);
  if (large !== undefined) return fileTooLarge(large, limits);
  const total = listed.reduce((sum, file) => sum + file.size, 0);
  if (total > limits.maxStepBytes) return stepTooLarge(total, limits);
  return undefined;
}

const SHORTEST_REDACTED_SECRET = 8;

function redactableSecrets(secrets: readonly string[]): readonly string[] {
  return secrets.filter((secret) => secret.length >= SHORTEST_REDACTED_SECRET);
}

export function redactFreeformText(
  text: string,
  secrets: readonly string[],
): string {
  return redactableSecrets(secrets).reduce(
    (current, secret) => current.replaceAll(secret, "[redacted]"),
    text,
  );
}

export function redactFreeformFiles(
  files: readonly FreeformFile[],
  secrets: readonly string[],
): readonly FreeformFile[] {
  const redacted = redactableSecrets(secrets);
  return files.map((file) => {
    if (file.rule.kind === "image" || redacted.length === 0) return file;
    const text = new TextDecoder().decode(file.bytes);
    const kept = redactFreeformText(text, redacted);
    return kept === text
      ? file
      : { ...file, bytes: new TextEncoder().encode(kept) };
  });
}

export function freeformFileArtifactName(
  assignment: Pick<JobAssignment, "jobId" | "fence">,
  relativePath: string,
): string {
  return `out-${assignment.jobId}-${assignment.fence}/${relativePath}`;
}

function nameProblem(
  assignment: Pick<JobAssignment, "jobId" | "fence">,
  relativePath: string,
): ExecutionOutcome | undefined {
  const unkept = pathProblem(relativePath);
  if (unkept !== undefined) {
    return outputFault(
      "FREEFORM_OUTPUT_PATH_REFUSED",
      `${unkept} ${NOTHING_PUBLISHED}`,
    );
  }
  if (
    freeformFileArtifactName(assignment, relativePath).length >
      MAX_ARTIFACT_NAME_LENGTH
  ) {
    return outputFault(
      "FREEFORM_OUTPUT_PATH_REFUSED",
      `out/${relativePath} has too long a path to keep as an artifact name; use shorter folder and file names. ${NOTHING_PUBLISHED}`,
    );
  }
  return undefined;
}

function typeRefused(relativePath: string): ExecutionOutcome {
  return outputFault(
    "FREEFORM_OUTPUT_TYPE_REFUSED",
    `out/${relativePath} is not a type a design step publishes. Write only ${
      DESIGN_FILE_EXTENSIONS.join(", ")
    } files in out/. ${NOTHING_PUBLISHED}`,
  );
}

async function readListed(
  outDir: string,
  file: Listed,
  limits: FreeformFileLimits,
): Promise<Uint8Array | ExecutionOutcome> {
  let bytes: Uint8Array;
  try {
    bytes = await readPlainFile(join(outDir, file.relativePath));
  } catch (error) {
    if (error instanceof NotPlainFileError) {
      return notPlainFile(file.relativePath);
    }
    throw error;
  }
  if (bytes.byteLength > limits.maxFileBytes) {
    return fileTooLarge({ ...file, size: bytes.byteLength }, limits);
  }
  return bytes;
}

export async function collectFreeformFiles(
  outDir: string,
  assignment: Pick<JobAssignment, "jobId" | "fence">,
  limits: FreeformFileLimits = DESIGN_FILE_LIMITS,
): Promise<readonly FreeformFile[] | ExecutionOutcome> {
  const listed = await listOutput(outDir, limits);
  if (isFreeformFileFault(listed)) return listed;
  for (const file of listed) {
    const problem = nameProblem(assignment, file.relativePath);
    if (problem !== undefined) return problem;
    if (designFileRule(file.relativePath) === undefined) {
      return typeRefused(file.relativePath);
    }
  }
  const overLimit = limitProblem(listed, limits);
  if (overLimit !== undefined) return overLimit;
  const files: FreeformFile[] = [];
  let total = 0;
  for (const file of listed) {
    const bytes = await readListed(outDir, file, limits);
    if (!(bytes instanceof Uint8Array)) return bytes;
    total += bytes.byteLength;
    if (total > limits.maxStepBytes) return stepTooLarge(total, limits);
    files.push({
      relativePath: file.relativePath,
      bytes,
      rule: designFileRule(file.relativePath)!,
    });
  }
  return files;
}

function publishFault(relativePath: string, error: unknown): ExecutionOutcome {
  return harnessFault(
    "FREEFORM_OUTPUT_PUBLISH_FAILED",
    `out/${relativePath} could not be published: ${
      error instanceof Error ? error.message : String(error)
    }`,
    502,
    true,
    OUTPUT_FAULT_TITLE,
  );
}

export async function publishFreeformFiles(options: {
  assignment: Pick<JobAssignment, "jobId" | "fence">;
  publish: PublishArtifact;
  signal: AbortSignal;
  files: readonly FreeformFile[];
  source: string;
  subjectHeadSha?: string;
}): Promise<readonly ArtifactRef[] | ExecutionOutcome> {
  const { assignment } = options;
  const published: ArtifactRef[] = [];
  for (const file of options.files) {
    let artifact: ArtifactRef;
    try {
      artifact = await options.publish({
        idempotencyKey:
          `freeform-file:${assignment.jobId}:${assignment.fence}:${file.relativePath}`,
        artifactType: file.rule.artifactType,
        mediaType: file.rule.mediaType,
        name: freeformFileArtifactName(assignment, file.relativePath),
        bytes: file.bytes,
        ...(options.subjectHeadSha === undefined
          ? {}
          : { subjectHeadSha: options.subjectHeadSha }),
        metadata: {
          source: options.source,
          immutable: true,
          designKind: file.rule.kind,
        },
      }, options.signal);
    } catch (error) {
      return publishFault(file.relativePath, error);
    }
    if (artifact.sha256 !== await sha256Hex(file.bytes)) {
      return harnessFault(
        "FREEFORM_OUTPUT_DIGEST_MISMATCH",
        `The published digest of out/${file.relativePath} differs from the bytes the step wrote.`,
        500,
        false,
        OUTPUT_FAULT_TITLE,
      );
    }
    published.push(artifact);
  }
  return published;
}
