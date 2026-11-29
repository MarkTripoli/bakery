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
const MAX_FRONT_MATTER_LENGTH = 16_000;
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

export type SkillMdProblem = Readonly<{
  line: number;
  code: string;
  message: string;
}>;

type YamlFault = Readonly<{ line: number; column: number; message: string }>;

function quotedValueWord(text: string, colon: number): string {
  const before = text.slice(0, colon).split(/[.!?]\s+/).pop() ?? "";
  return before.trim().split(/\s+/).slice(-2).join(" ");
}

function bracketCloses(
  lines: readonly string[],
  first: number,
  column: number,
): boolean {
  let depth = 0;
  let quote = "";
  let previous = "";
  for (let index = first; index < lines.length; index++) {
    const line = lines[index];
    for (let at = index === first ? column : 0; at < line.length; at++) {
      const char = line[at];
      if (quote) {
        if (char === "\\" && quote === '"') at++;
        else if (char === quote) quote = "";
        continue;
      }
      if ((char === '"' || char === "'") && "[{,:".includes(previous)) {
        quote = char;
      } else if (char === "[" || char === "{") {
        depth++;
      } else if ((char === "]" || char === "}") && --depth === 0) {
        return true;
      }
      if (char.trim()) previous = char;
    }
  }
  return false;
}

function unclosedBracketField(
  frontMatter: readonly string[],
  lastLine: number,
): { index: number; column: number; key: string; bracket: string } | undefined {
  for (
    let index = Math.min(lastLine, frontMatter.length) - 1;
    index >= 0;
    index--
  ) {
    const field = /^([A-Za-z0-9_-]+)\s*:\s*([[{])(.*)$/.exec(
      frontMatter[index],
    );
    if (!field) continue;
    const bracket = field[2];
    const opening = frontMatter[index].indexOf(bracket);
    if (bracketCloses(frontMatter, index, opening)) continue;
    return {
      index,
      column: opening + 1,
      key: field[1],
      bracket,
    };
  }
  return undefined;
}

function yamlFault(
  error: unknown,
  frontMatter: readonly string[],
): YamlFault {
  const position = error instanceof YAMLParseError
    ? error.linePos?.[0]
    : undefined;
  const yamlLine = position?.line ?? 1;
  const line = yamlLine + 1;
  const column = position?.col ?? 1;
  const code = error instanceof YAMLParseError ? error.code : undefined;
  const text = frontMatter[yamlLine - 1] ?? "";
  const field = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(text);
  const at = (message: string, faultColumn = column): YamlFault => ({
    line,
    column: faultColumn,
    message: `Column ${faultColumn}: ${message}`,
  });
  const unclosed = unclosedBracketField(frontMatter, yamlLine);
  if (unclosed) {
    const kind = unclosed.bracket === "["
      ? "a list, and the list"
      : "a group of fields, and the group";
    return {
      line: unclosed.index + 2,
      column: unclosed.column,
      message:
        `Column ${unclosed.column}: The ${unclosed.key} starts with "${unclosed.bracket}", so YAML reads it as ${kind} never closes. If the ${unclosed.key} is text, put all of it in quotes.`,
    };
  }
  if (code === "TAB_AS_INDENT" || /^\s*\t/.test(text)) {
    return at(
      `Line ${line} starts with a tab. YAML only allows spaces for indenting.`,
      1,
    );
  }
  if (code === "DUPLICATE_KEY" && field) {
    const first = frontMatter.findIndex((candidate) =>
      new RegExp(`^${field[1]}\\s*:`).test(candidate)
    ) + 2;
    return at(
      `"${
        field[1]
      }" appears twice, on lines ${first} and ${line}. Keep one and delete the other.`,
    );
  }
  if (
    (code === "BLOCK_AS_IMPLICIT_KEY" || code === "MULTILINE_IMPLICIT_KEY" ||
      code === "UNEXPECTED_TOKEN") && field && field[2].includes(": ")
  ) {
    const valueStart = text.length - field[2].length;
    const colon = field[2].indexOf(": ");
    return at(
      `The colon after "${
        quotedValueWord(field[2], colon)
      }" starts a new field, so the ${field[1]} stops there. Put the whole ${
        field[1]
      } in quotes.`,
      valueStart + colon + 1,
    );
  }
  if (code === "MISSING_CHAR" && /^[A-Za-z0-9_-]+:[^\s]/.test(text)) {
    return at(`Line ${line} needs a space after the colon.`);
  }
  if (code === "MISSING_CHAR" && /["']/.test(text)) {
    const opening = text.search(/["']/) + 1;
    return at(
      `The quote that opens at column ${opening} never closes. Add the closing quote at the end of the value.`,
    );
  }
  if (code === "BAD_INDENT") {
    return at(
      `Line ${line} is indented differently from the lines around it. Line it up with the other fields at its level. Each level is two spaces.`,
    );
  }
  if (
    code === "BAD_ALIAS" || code === "ALIAS_PROPS" ||
    code === "MULTIPLE_ANCHORS" || code === "MULTIPLE_TAGS" ||
    code === "TAG_RESOLVE_FAILED" ||
    /alias|anchor/i.test(error instanceof Error ? error.message : "")
  ) {
    return at(
      `Line ${line} uses a YAML feature Bakery does not read. Write the value out in full.`,
    );
  }
  return at(
    `Bakery can't read line ${line} from column ${column}. Look for a missing colon, quote or bracket just before it.`,
  );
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

type FrontMatterRead = Readonly<{
  problems: readonly SkillMdProblem[];
  parsed: unknown;
  frontMatter: readonly string[];
}>;

function readFrontMatter(text: string, fileName: string): FrontMatterRead {
  const refused = (problem: SkillMdProblem): FrontMatterRead => ({
    problems: [problem],
    parsed: null,
    frontMatter: [],
  });
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FRONT_MATTER_FENCE) {
    return refused({
      line: 1,
      code: "front_matter_missing",
      message:
        `${fileName} has no front matter. It must start with a name and a description between two --- lines.`,
    });
  }
  const end = lines.findIndex((line, index) =>
    index > 0 && line.trimEnd() === FRONT_MATTER_FENCE
  );
  if (end < 0) {
    return refused({
      line: 1,
      code: "front_matter_unclosed",
      message:
        "The front matter starts on line 1 but never ends. Add a line with --- after the last field.",
    });
  }
  const frontMatter = lines.slice(1, end);
  const frontMatterLength = frontMatter.reduce(
    (total, line) => total + line.length + 1,
    0,
  );
  if (frontMatterLength > MAX_FRONT_MATTER_LENGTH) {
    return refused({
      line: 2,
      code: "front_matter_too_long",
      message:
        `The front matter is ${frontMatterLength} characters. Use ${MAX_FRONT_MATTER_LENGTH} or fewer, and put longer text below the closing --- line.`,
    });
  }
  const crowded = frontMatter.findIndex((line) =>
    /^[A-Za-z0-9_-]+:[^\s:]/.test(line)
  );
  if (crowded >= 0) {
    const line = crowded + 2;
    return refused({
      line,
      code: "front_matter_yaml",
      message: `Column ${
        frontMatter[crowded].indexOf(":") + 2
      }: Line ${line} needs a space after the colon.`,
    });
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(frontMatter.join("\n"), {
      maxAliasCount: 0,
      uniqueKeys: true,
    });
  } catch (error) {
    const fault = yamlFault(error, frontMatter);
    return refused({
      line: fault.line,
      code: "front_matter_yaml",
      message: fault.message,
    });
  }
  if (
    parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))
  ) {
    return refused({
      line: 2,
      code: "field_type",
      message:
        "The front matter must be key: value pairs whose values are text.",
    });
  }
  return { problems: [], parsed, frontMatter };
}

export function parseSkillMdFrontMatter(
  text: string,
): Readonly<Record<string, unknown>> {
  const read = readFrontMatter(text, SKILL_MD);
  if (read.problems.length > 0 || read.parsed === null) invalid();
  return read.parsed as Record<string, unknown>;
}

export function skillMdFrontMatterProblems(
  text: string,
  fileName: string = SKILL_MD,
): readonly SkillMdProblem[] {
  const read = readFrontMatter(text, fileName);
  if (read.problems.length > 0) return read.problems;
  const { frontMatter } = read;
  const fields = (read.parsed ?? {}) as Record<string, unknown>;
  const fieldLine = (key: string): number => {
    const index = frontMatter.findIndex((line) =>
      new RegExp(`^${key}\\s*:`).test(line)
    );
    return index < 0 ? 1 : index + 2;
  };
  const problems: SkillMdProblem[] = [];
  const name = textFieldState(fields.name, MAX_NAME_LENGTH);
  if (name === "missing") {
    problems.push({
      line: fieldLine("name"),
      code: "name_missing",
      message: "Add a name to the front matter, like name: release-notes.",
    });
  } else if (name === "not_text") {
    problems.push({
      line: fieldLine("name"),
      code: "field_type",
      message: "name must be one line of text.",
    });
  } else if (name === "too_long") {
    problems.push({
      line: fieldLine("name"),
      code: "name_too_long",
      message: `The name is ${
        String(fields.name).trim().length
      } characters. Use ${MAX_NAME_LENGTH} or fewer.`,
    });
  }
  const description = textFieldState(fields.description);
  if (description === "missing") {
    problems.push({
      line: fieldLine("description"),
      code: "description_missing",
      message:
        "Add a description to the front matter. Agents use it to decide when to use the skill.",
    });
  } else if (description !== "ok") {
    problems.push({
      line: fieldLine("description"),
      code: "field_type",
      message: "description must be one line of text.",
    });
  }
  return problems;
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
