import {
  checkSkillMd,
  readSkillMdFrontMatter,
  SKILL_NAME_MAX_LENGTH,
  type SkillMdProblem,
} from "@bakery/contracts/skill-md-rules";
import { canonicalJson, sha256Hex } from "../../platform/canonical-json.ts";
import {
  compareByCodeUnitPath,
  isSkillExecutableMedia,
  skillFileSha256,
} from "./validation.ts";

export type SkillMdSourceFile = Readonly<{
  path: string;
  content: Uint8Array;
  isExecutable: boolean;
}>;

export type SkillMdManifestFile = Readonly<{
  path: string;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  isExecutable: boolean;
}>;

export type SkillMdManifest = Readonly<{
  schemaVersion: 1;
  name: string;
  description: string;
  license: string;
  entryPath: "SKILL.md";
  files: readonly SkillMdManifestFile[];
  digest: string;
}>;

export class SkillMdManifestInvalid extends Error {
  constructor() {
    super("SKILL_MD_MANIFEST_INVALID");
    this.name = "SkillMdManifestInvalid";
  }
}

const SKILL_MD = "SKILL.md";

const MEDIA_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".json": "application/json",
  ".md": "text/markdown",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
};

function invalid(): never {
  throw new SkillMdManifestInvalid();
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export type { SkillMdProblem };

export function parseSkillMdFrontMatter(
  text: string,
): Readonly<Record<string, unknown>> {
  const read = readSkillMdFrontMatter(text, SKILL_MD);
  if (read.problems.length > 0 || read.parsed === null) invalid();
  return read.parsed;
}

export function skillMdFrontMatterProblems(
  text: string,
  fileName: string = SKILL_MD,
): readonly SkillMdProblem[] {
  return checkSkillMd(text, { fileName });
}

function textFieldState(
  value: unknown,
  maxLength?: number,
): "missing" | "not_text" | "too_long" | "ok" {
  if (value === undefined || value === null) return "missing";
  if (typeof value !== "string") return "not_text";
  const text = value.trim();
  if (text.length < 1) return "missing";
  if ([...text].some(isDisallowedControl)) return "not_text";
  if (maxLength !== undefined && text.length > maxLength) return "too_long";
  return "ok";
}

function isDisallowedControl(character: string): boolean {
  const code = character.charCodeAt(0);
  return code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a);
}

function boundedText(value: unknown, maxLength?: number): string {
  if (textFieldState(value, maxLength) !== "ok") invalid();
  return String(value).trim();
}

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

export function skillFileMediaType(file: SkillMdSourceFile): string {
  const known = MEDIA_TYPE_BY_EXTENSION[extension(file.path)];
  const textual = decodeUtf8(file.content) !== null;
  const mediaType = known ??
    (textual ? "text/plain" : "application/octet-stream");
  if (file.isExecutable && !isSkillExecutableMedia(mediaType)) {
    return textual ? "text/plain" : "application/octet-stream";
  }
  return mediaType;
}

export async function deriveSkillMdManifest(
  files: readonly SkillMdSourceFile[],
  license: string,
): Promise<SkillMdManifest> {
  const entry = files.find((file) => file.path === SKILL_MD);
  if (!entry) invalid();
  const text = decodeUtf8(entry.content);
  if (text === null) invalid();
  const frontMatter = parseSkillMdFrontMatter(text);
  const name = boundedText(frontMatter.name, SKILL_NAME_MAX_LENGTH);
  const description = boundedText(frontMatter.description);
  const described = await Promise.all(files.map(async (file) => ({
    path: file.path,
    mediaType: skillFileMediaType(file),
    sizeBytes: file.content.byteLength,
    sha256: await skillFileSha256(file.content),
    isExecutable: file.isExecutable,
  })));
  described.sort(compareByCodeUnitPath);
  const unsigned = {
    schemaVersion: 1 as const,
    name,
    description,
    license,
    entryPath: SKILL_MD as typeof SKILL_MD,
    files: described,
  };
  return Object.freeze({
    ...unsigned,
    files: Object.freeze(described.map((file) => Object.freeze(file))),
    digest: await sha256Hex(canonicalJson(unsigned)),
  });
}
