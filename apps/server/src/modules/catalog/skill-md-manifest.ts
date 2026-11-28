import { parse as parseYaml, YAMLParseError } from "yaml";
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
const MAX_NAME_LENGTH = 200;
const FRONT_MATTER_FENCE = "---";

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

function frontMatterLines(text: string): string[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FRONT_MATTER_FENCE) invalid();
  const end = lines.findIndex((line, index) =>
    index > 0 && line.trimEnd() === FRONT_MATTER_FENCE
  );
  if (end < 0) invalid();
  return lines.slice(1, end);
}

export function parseSkillMdFrontMatter(
  text: string,
): Readonly<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = parseYaml(frontMatterLines(text).join("\n"), {
      maxAliasCount: 0,
      uniqueKeys: true,
    });
  } catch {
    return invalid();
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    invalid();
  }
  return parsed as Record<string, unknown>;
}

export type SkillMdProblem = Readonly<{
  line: number;
  code: string;
  message: string;
}>;

const FRONT_MATTER_EXAMPLE = [
  FRONT_MATTER_FENCE,
  "name: my-skill",
  "description: What the skill does and when to use it.",
  FRONT_MATTER_FENCE,
].map((line) => `"${line}"`).join(", then ");

function yamlReason(error: unknown): string {
  const first = error instanceof Error ? error.message.split("\n")[0] : "";
  return first.replace(/ at line \d+, column \d+:?$/, "");
}

function textFieldState(
  value: unknown,
  maxLength?: number,
): "missing" | "not_text" | "invalid" | "ok" {
  if (value === undefined || value === null) return "missing";
  if (typeof value !== "string") return "not_text";
  const text = value.trim();
  if (text.length < 1) return "missing";
  if (maxLength !== undefined && text.length > maxLength) return "invalid";
  return [...text].some(isDisallowedControl) ? "invalid" : "ok";
}

export function skillMdFrontMatterProblems(
  text: string,
): readonly SkillMdProblem[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FRONT_MATTER_FENCE) {
    return [{
      line: 1,
      code: "front_matter_missing",
      message:
        `SKILL.md has no front matter, so no agent can tell what the skill is. Add four lines at the very top, each on its own line: ${FRONT_MATTER_EXAMPLE}.`,
    }];
  }
  const end = lines.findIndex((line, index) =>
    index > 0 && line.trimEnd() === FRONT_MATTER_FENCE
  );
  if (end < 0) {
    return [{
      line: 1,
      code: "front_matter_unclosed",
      message:
        "The front matter starts on line 1 but never ends. Add a line with only --- after the last field.",
    }];
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(lines.slice(1, end).join("\n"), {
      maxAliasCount: 0,
      uniqueKeys: true,
    });
  } catch (error) {
    const yamlLine = error instanceof YAMLParseError
      ? error.linePos?.[0]?.line
      : undefined;
    const line = yamlLine === undefined ? 2 : yamlLine + 1;
    return [{
      line,
      code: "front_matter_yaml_invalid",
      message: `Line ${line} of the front matter is not valid YAML (${
        yamlReason(error)
      }). Write each field on its own line as name: value.`,
    }];
  }
  if (
    parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))
  ) {
    return [{
      line: 2,
      code: "front_matter_not_fields",
      message:
        "The front matter must be fields written as name: value, for example name: my-skill.",
    }];
  }
  const fields = (parsed ?? {}) as Record<string, unknown>;
  const fieldLine = (key: string): number => {
    const index = lines.slice(1, end).findIndex((line) =>
      new RegExp(`^${key}\\s*:`).test(line)
    );
    return index < 0 ? 2 : index + 2;
  };
  const closing = end + 1;
  const problems: SkillMdProblem[] = [];
  const name = textFieldState(fields.name, MAX_NAME_LENGTH);
  if (name === "missing") {
    problems.push({
      line: closing,
      code: "name_missing",
      message:
        `The front matter has no name. Add a line like "name: my-skill" before line ${closing}.`,
    });
  } else if (name === "not_text") {
    problems.push({
      line: fieldLine("name"),
      code: "name_not_text",
      message: `The name on line ${
        fieldLine("name")
      } must be text, like "name: my-skill". Replace the value on that line.`,
    });
  } else if (name === "invalid") {
    problems.push({
      line: fieldLine("name"),
      code: "name_invalid",
      message:
        `The name must be one line of at most ${MAX_NAME_LENGTH} characters with no control characters. Shorten or retype it.`,
    });
  }
  const description = textFieldState(fields.description);
  if (description === "missing") {
    problems.push({
      line: closing,
      code: "description_missing",
      message:
        `The front matter has no description. Add a line like "description: What the skill does and when to use it." before line ${closing}.`,
    });
  } else if (description === "not_text") {
    problems.push({
      line: fieldLine("description"),
      code: "description_not_text",
      message: `The description on line ${
        fieldLine("description")
      } must be text, like "description: What the skill does." Replace the value on that line.`,
    });
  } else if (description === "invalid") {
    problems.push({
      line: fieldLine("description"),
      code: "description_invalid",
      message:
        "The description has control characters in it. Retype it as plain text.",
    });
  }
  return problems;
}

function isDisallowedControl(character: string): boolean {
  const code = character.charCodeAt(0);
  return code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a);
}

function boundedText(value: unknown, maxLength?: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < 1 || (maxLength !== undefined && text.length > maxLength)) {
    invalid();
  }
  if ([...text].some(isDisallowedControl)) invalid();
  return text;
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
  const name = boundedText(frontMatter.name, MAX_NAME_LENGTH);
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
