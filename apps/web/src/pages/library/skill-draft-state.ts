import type { MessageKey } from "@bakery/i18n";
import type {
  SkillDraftCheckResponse,
  SkillDraftResponse,
} from "../../api/client.ts";
import {
  SKILL_DRAFT_TOO_LARGE,
  SKILL_DRAFT_UNCHANGED,
  SKILL_FILE_STORAGE_UNCONFIGURED,
  SKILL_PATH_COLLISION,
} from "@bakery/contracts/skill-storage-reasons";
import {
  asyncKindForError,
  failureStatus,
  problemReason,
} from "../../app/async-state.ts";
import type { Words } from "./skills-state.ts";

export const SKILL_BYTES_LIMIT = 10 * 1024 * 1024;
export const SKILL_FILES_LIMIT = 256;
export const SKILL_NAME_LIMIT = 200;
export const SKILL_SLUG_LIMIT = 100;
export const SKILL_ENTRY_FILE = "SKILL.md";
export const SKILL_FILE_NAME_LIMIT = 500;

export type DraftFile = {
  readonly id: string;
  readonly path: string;
  readonly mediaType: string;
  readonly isExecutable: boolean;
  readonly sizeBytes: number;
  readonly sha256: string;
};
export type DraftProblemSeverity = "error" | "warning" | "todo";
export type DraftProblem = {
  readonly file: string | null;
  readonly line: number | null;
  readonly column: number | null;
  readonly severity: DraftProblemSeverity;
  readonly params: Readonly<Record<string, string | number>>;
  readonly code: string;
  readonly message: string;
  readonly missingPath: string | null;
};
export type TypedDraft = Omit<SkillDraftResponse, "files"> & {
  readonly files: readonly DraftFile[];
};
export type TypedCheck = Omit<SkillDraftCheckResponse, "problems"> & {
  readonly problems: readonly DraftProblem[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asFile(value: unknown): DraftFile | null {
  if (!isRecord(value)) return null;
  const { id, path, mediaType, isExecutable, sizeBytes, sha256 } = value;
  return typeof id === "string" && typeof path === "string" &&
      typeof mediaType === "string" && typeof isExecutable === "boolean" &&
      typeof sizeBytes === "number" && typeof sha256 === "string"
    ? { id, path, mediaType, isExecutable, sizeBytes, sha256 }
    : null;
}

function asParams(
  value: Record<string, unknown>,
): Readonly<Record<string, string | number>> {
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      typeof item === "string" || typeof item === "number" ? [[key, item]] : []
    ),
  );
}

function asProblem(value: unknown): DraftProblem | null {
  if (!isRecord(value)) return null;
  const { file, line, column, severity, params, code, message, missingPath } =
    value;
  if (typeof message !== "string" || typeof code !== "string") return null;
  const located = /^Column (\d+): ([\s\S]*)$/.exec(message);
  return {
    file: typeof file === "string" ? file : null,
    line: typeof line === "number" ? line : null,
    column: typeof column === "number"
      ? column
      : located === null
      ? null
      : Number(located[1]),
    severity: severity === "warning" || severity === "todo"
      ? severity
      : "error",
    params: isRecord(params) ? asParams(params) : {},
    code,
    message: located === null ? message : located[2]!,
    missingPath: typeof missingPath === "string" ? missingPath : null,
  };
}

export function typedDraft(draft: SkillDraftResponse): TypedDraft {
  return {
    ...draft,
    files: draft.files.flatMap((value) => {
      const file = asFile(value);
      return file === null ? [] : [file];
    }),
  };
}

export function typedCheck(check: SkillDraftCheckResponse): TypedCheck {
  return {
    ...check,
    problems: check.problems.flatMap((value) => {
      const problem = asProblem(value);
      return problem === null ? [] : [problem];
    }),
  };
}

const TEXT_TYPES = new Set([
  "application/json",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/xml",
  "application/javascript",
  "application/x-sh",
]);

export function isTextMedia(mediaType: string): boolean {
  const base = mediaType.split(";")[0]!.trim().toLowerCase();
  return base.startsWith("text/") || TEXT_TYPES.has(base) ||
    base.endsWith("+json") || base.endsWith("+xml");
}

const MEDIA_BY_EXTENSION: Readonly<Record<string, string>> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  sh: "text/x-shellscript",
  bash: "text/x-shellscript",
  py: "text/x-python",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/typescript",
  rb: "text/x-ruby",
  css: "text/css",
  html: "text/html",
};

const SCRIPT_EXTENSIONS = new Set(["sh", "bash", "py"]);

function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function mediaTypeOf(path: string): string {
  return MEDIA_BY_EXTENSION[extensionOf(path)] ?? "text/plain";
}

export function isTextContent(contentBase64: string): boolean {
  const bytes = base64ToBytes(contentBase64);
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const SIGNATURES: readonly (readonly [string, readonly number[]])[] = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/gif", [0x47, 0x49, 0x46, 0x38]],
  ["application/pdf", [0x25, 0x50, 0x44, 0x46, 0x2d]],
];

function signatureType(bytes: Uint8Array): string | null {
  for (const [type, prefix] of SIGNATURES) {
    if (prefix.every((value, index) => bytes[index] === value)) return type;
  }
  const riff = [0x52, 0x49, 0x46, 0x46];
  const webp = [0x57, 0x45, 0x42, 0x50];
  return riff.every((value, index) => bytes[index] === value) &&
      webp.every((value, index) => bytes[8 + index] === value)
    ? "image/webp"
    : null;
}

export function mediaTypeFor(
  path: string,
  contentBase64: string,
  declared = "",
): string {
  const bytes = base64ToBytes(contentBase64);
  const sniffed = signatureType(bytes);
  if (sniffed !== null) return sniffed;
  if (isTextContent(contentBase64)) return mediaTypeOf(path);
  const base = declared.split(";")[0]!.trim().toLowerCase();
  return base === "" || base === "application/octet-stream" ||
      isTextMedia(base)
    ? "application/octet-stream"
    : base;
}

function base64ToBytes(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

export function isScript(path: string): boolean {
  return SCRIPT_EXTENSIONS.has(extensionOf(path));
}

export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function base64ToText(value: string): string {
  return new TextDecoder().decode(base64ToBytes(value));
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
export function slugOf(name: string): string {
  const slug = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, SKILL_SLUG_LIMIT).replace(/-+$/g, "");
  return slug === "" ? "skill" : slug;
}

export function groupFiles(
  draft: Pick<TypedDraft, "files" | "entryPath">,
): { entry: DraftFile | null; others: DraftFile[] } {
  const entry = draft.files.find((file) => file.path === draft.entryPath) ??
    null;
  return {
    entry,
    others: draft.files.filter((file) => file !== entry),
  };
}
export function pathTaken(
  files: readonly Pick<DraftFile, "path">[],
  path: string,
  except?: string,
): boolean {
  const wanted = path.toLowerCase();
  return files.some((file) =>
    file.path !== except && file.path.toLowerCase() === wanted
  );
}

export type PathProblem = "empty" | "tooLong" | "invalid" | "taken" | "full";
export function pathProblem(
  files: readonly Pick<DraftFile, "path">[],
  path: string,
  except?: string,
): PathProblem | null {
  const text = path.trim();
  if (text === "") return "empty";
  if (text.length > SKILL_FILE_NAME_LIMIT) return "tooLong";
  if (
    text.startsWith("/") || text.endsWith("/") || text.includes("\\") ||
    text.split("/").some((part) => part === "" || part === "." || part === "..")
  ) return "invalid";
  if (pathTaken(files, text, except)) return "taken";
  if (except === undefined && files.length >= SKILL_FILES_LIMIT) return "full";
  return null;
}

const SPLIT_NAME_FROM = 16;
const SHOWN_END_LENGTH = 12;

export function splitName(path: string): { head: string; end?: string } {
  return path.length <= SPLIT_NAME_FROM ? { head: path } : {
    head: path.slice(0, -SHOWN_END_LENGTH),
    end: path.slice(-SHOWN_END_LENGTH),
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function sizeWords(
  draft: Pick<TypedDraft, "files" | "totalBytes">,
  locale: string,
): Words {
  const megabytes = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: draft.totalBytes === 0 ? 0 : 1,
  }).format(draft.totalBytes / (1024 * 1024));
  return {
    key: "library.skills.editor.size" as MessageKey,
    values: { used: megabytes, count: draft.files.length },
  };
}
export type Said = string | Words;

export function problemWords(
  problem: DraftProblem,
): { where: Said; sentence: Said } {
  if (problem.code === "license") {
    return {
      where: said("library.skills.editor.problems.where.settings"),
      sentence: said("library.skills.editor.problems.licence"),
    };
  }
  if (problem.file === null) {
    return {
      where: said("library.skills.editor.problems.where.whole"),
      sentence: problem.message,
    };
  }
  return {
    where: problem.line === null ? problem.file : problem.column === null
      ? {
        key: "library.skills.editor.problems.where.line" as MessageKey,
        values: { file: problem.file, line: problem.line },
      }
      : {
        key: "library.skills.editor.problems.where.column" as MessageKey,
        values: {
          file: problem.file,
          line: problem.line,
          column: problem.column,
        },
      },
    sentence: problem.message,
  };
}

function said(key: string): Words {
  return { key: key as MessageKey, values: {} };
}

export type DraftFailure =
  | "forbidden"
  | "conflict"
  | "tooLarge"
  | "rejected"
  | "licenceRejected"
  | "nameTaken"
  | "offline"
  | "storageUnconfigured"
  | "unchanged"
  | "failed";

export function licenceFailure(error: unknown): DraftFailure {
  const failure = draftFailure(error);
  return failure === "rejected" ? "licenceRejected" : failure;
}

export function draftFailure(error: unknown): DraftFailure {
  if (asyncKindForError(error) === "offline") return "offline";
  if (problemReason(error) === SKILL_FILE_STORAGE_UNCONFIGURED) {
    return "storageUnconfigured";
  }
  if (problemReason(error) === SKILL_DRAFT_UNCHANGED) return "unchanged";
  switch (failureStatus(error)) {
    case 403:
      return "forbidden";
    case 409:
      switch (problemReason(error)) {
        case SKILL_PATH_COLLISION:
          return "nameTaken";
        case SKILL_DRAFT_TOO_LARGE:
          return "tooLarge";
        default:
          return "conflict";
      }
    case 412:
      return "conflict";
    case 413:
      return "tooLarge";
    case 422:
      return "rejected";
    default:
      return "failed";
  }
}
