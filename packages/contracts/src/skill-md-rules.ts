import { parse as parseYaml } from "yaml";
import { classifyYamlFault } from "./workflow-compiler/yaml-faults.ts";

export const SKILL_MD_FILE_NAME = "SKILL.md";
export const SKILL_NAME_MAX_LENGTH = 64;
export const SKILL_DESCRIPTION_MAX_LENGTH = 1024;
export const SKILL_MD_ADVISED_LINES = 500;
export const SKILL_FRONT_MATTER_MAX_LENGTH = 16_000;

const FENCE = "---";
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED_NAME_PATTERN = /anthropic|claude/;
const STANDARD_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
]);
const CLAUDE_CODE_FIELDS: ReadonlySet<string> = new Set([
  "argument-hint",
  "disable-model-invocation",
  "user-invocable",
  "when_to_use",
  "model",
  "effort",
  "context",
  "agent",
  "hooks",
  "paths",
  "shell",
]);

export const SKILL_MD_RULE_CODES: ReadonlySet<string> = new Set([
  "front_matter_missing",
  "front_matter_unclosed",
  "front_matter_too_long",
  "front_matter_yaml",
  "name_missing",
  "name_invalid",
  "name_too_long",
  "name_reserved",
  "name_folder",
  "description_missing",
  "description_too_long",
  "field_type",
  "field_unknown",
  "field_claude_code",
  "allowed_tools_list",
  "skill_md_long",
  "template_text",
]);

export type SkillMdSeverity = "error" | "warning" | "todo";
export type SkillMdParams = Readonly<Record<string, string | number>>;
export type SkillMdProblem = Readonly<{
  line: number;
  column: number | null;
  code: string;
  severity: SkillMdSeverity;
  params: SkillMdParams;
  message: string;
}>;
export type SkillMdOptions = Readonly<{
  fileName?: string;
  imported?: boolean;
  folder?: string | null;
}>;

export const SKILL_MD_TEMPLATE_SECTIONS = [
  {
    key: "purpose",
    heading: "Purpose",
    lines: [
      "Say what this skill helps an agent do, in one or two sentences.",
    ],
  },
  {
    key: "inputs",
    heading: "Inputs",
    lines: [
      "List what the agent needs before it starts, such as a file, a branch or a ticket.",
    ],
  },
  {
    key: "steps",
    heading: "Steps",
    lines: [
      "1. Write the first thing the agent does.",
      "2. Write the next thing. Add as many steps as you need.",
    ],
  },
  {
    key: "done",
    heading: "Done when",
    lines: ["Say how the agent knows the work is finished."],
  },
  {
    key: "ask",
    heading: "When to ask",
    lines: [
      "Say when the agent should stop and ask a person instead of guessing.",
    ],
  },
] as const;

const TEMPLATE_LINES: ReadonlySet<string> = new Set(
  SKILL_MD_TEMPLATE_SECTIONS.flatMap((section) => section.lines),
);

export function validSkillName(raw: string): string | null {
  const name = raw.normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return name === "" || name.length > SKILL_NAME_MAX_LENGTH ? null : name;
}

export function skillMdTemplate(skillName: string): string {
  const name = validSkillName(skillName) ?? "";
  const heading = skillName.trim() === "" ? name : skillName.trim();
  const sections = SKILL_MD_TEMPLATE_SECTIONS.map((section) =>
    ["## " + section.heading, ...section.lines].join("\n")
  ).join("\n\n");
  return [
    "---",
    "name: " + name,
    "description:",
    "---",
    "",
    "# " + heading,
    "",
    sections,
    "",
  ].join("\n");
}

export type FrontMatterRead = Readonly<{
  problems: readonly SkillMdProblem[];
  parsed: Readonly<Record<string, unknown>> | null;
  frontMatter: readonly string[];
  bodyStart: number;
}>;

function make(
  code: string,
  severity: SkillMdSeverity,
  line: number,
  message: string,
  params: SkillMdParams = {},
  column: number | null = null,
): SkillMdProblem {
  return { line, column, code, severity, params, message };
}

function yamlFault(
  error: unknown,
  frontMatter: readonly string[],
): SkillMdProblem {
  const fault = classifyYamlFault(error, frontMatter);
  const line = fault.line + 1;
  const at = (message: string) =>
    make(
      "front_matter_yaml",
      "error",
      line,
      "Column " + fault.column + ": " + message,
      {},
      fault.column,
    );
  switch (fault.kind) {
    case "bracket_unclosed": {
      const kind = fault.bracket === "["
        ? "a list, and the list"
        : "a group of fields, and the group";
      return at(
        "The " + fault.key + ' starts with "' + fault.bracket +
          '", so YAML reads it as ' + kind + " never closes. If the " +
          fault.key + " is text, put all of it in quotes.",
      );
    }
    case "tab_indent":
      return at(
        "Line " + line +
          " starts with a tab. YAML only allows spaces for indenting.",
      );
    case "duplicate_key":
      return at(
        '"' + fault.key + '" appears twice, on lines ' +
          (fault.firstLine + 1) + " and " + line +
          ". Keep one and delete the other.",
      );
    case "colon_in_value":
      return at(
        'The colon after "' + fault.word + '" starts a new field, so the ' +
          fault.key + " stops there. Put the whole " + fault.key +
          " in quotes.",
      );
    case "colon_space_missing":
      return at("Line " + line + " needs a space after the colon.");
    case "quote_unclosed":
      return at(
        "The quote that opens at column " + fault.quoteColumn +
          " never closes. Add the closing quote at the end of the value.",
      );
    case "indent_mismatch":
      return at(
        "Line " + line +
          " is indented differently from the lines around it. Line it up with the other fields at its level. Each level is two spaces.",
      );
    case "alias_unsupported":
    case "tag_unsupported":
      return at(
        "Line " + line +
          " uses a YAML feature Bakery does not read. Write the value out in full.",
      );
    case "unreadable":
      return at(
        "Bakery can't read line " + line + " from column " + fault.column +
          ". Look for a missing colon, quote or bracket just before it.",
      );
  }
}

export function readSkillMdFrontMatter(
  text: string,
  fileName: string,
): FrontMatterRead {
  const refused = (problem: SkillMdProblem): FrontMatterRead => ({
    problems: [problem],
    parsed: null,
    frontMatter: [],
    bodyStart: 0,
  });
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) {
    return refused(make(
      "front_matter_missing",
      "error",
      1,
      fileName +
        " has no front matter. It must start with a name and a description between two --- lines.",
    ));
  }
  const end = lines.findIndex((line, index) =>
    index > 0 && line.trimEnd() === FENCE
  );
  if (end < 0) {
    return refused(make(
      "front_matter_unclosed",
      "error",
      1,
      "The front matter starts on line 1 but never ends. Add a line with --- after the last field.",
    ));
  }
  const frontMatter = lines.slice(1, end);
  const length = frontMatter.reduce(
    (total, line) => total + line.length + 1,
    0,
  );
  if (length > SKILL_FRONT_MATTER_MAX_LENGTH) {
    return refused(make(
      "front_matter_too_long",
      "error",
      2,
      "The front matter is " + length + " characters. Use " +
        SKILL_FRONT_MATTER_MAX_LENGTH +
        " or fewer, and put longer text below the closing --- line.",
      { count: length, limit: SKILL_FRONT_MATTER_MAX_LENGTH },
    ));
  }
  const crowded = frontMatter.findIndex((line) =>
    /^[A-Za-z0-9_-]+:[^\s:]/.test(line)
  );
  if (crowded >= 0) {
    const line = crowded + 2;
    const column = frontMatter[crowded].indexOf(":") + 2;
    return refused(make(
      "front_matter_yaml",
      "error",
      line,
      "Column " + column + ": Line " + line + " needs a space after the colon.",
      {},
      column,
    ));
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(frontMatter.join("\n"), {
      maxAliasCount: 0,
      uniqueKeys: true,
    });
  } catch (error) {
    return refused(yamlFault(error, frontMatter));
  }
  if (
    parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))
  ) {
    return refused(make(
      "field_type",
      "error",
      2,
      "The front matter must be key: value pairs whose values are text.",
      { field: "front matter", shape: "pairs" },
    ));
  }
  return {
    problems: [],
    parsed: parsed as Readonly<Record<string, unknown>> | null,
    frontMatter,
    bodyStart: end + 1,
  };
}

function isDisallowedControl(character: string): boolean {
  const code = character.charCodeAt(0);
  return code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a);
}

function textState(value: unknown): "missing" | "not_text" | "ok" {
  if (value === undefined || value === null) return "missing";
  if (typeof value !== "string") return "not_text";
  if (value.trim().length < 1) return "missing";
  return [...value].some(isDisallowedControl) ? "not_text" : "ok";
}

function isPairs(value: unknown): boolean {
  return typeof value === "object" && value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string");
}

function fieldLineOf(frontMatter: readonly string[], key: string): number {
  const index = frontMatter.findIndex((line) =>
    line.startsWith(key + ":") || line.startsWith(key + " :")
  );
  return index < 0 ? 1 : index + 2;
}

export function skillMdTemplateLines(text: string): readonly number[] {
  const read = readSkillMdFrontMatter(text, SKILL_MD_FILE_NAME);
  if (read.problems.length > 0) return [];
  return text.replace(/^﻿/, "").split(/\r?\n/).flatMap((line, index) =>
    index >= read.bodyStart && TEMPLATE_LINES.has(line.trim())
      ? [index + 1]
      : []
  );
}

export type SkillMdFrontMatterSpan = Readonly<{
  endLine: number;
  fields: readonly string[];
  readable: boolean;
}>;

export function skillMdFrontMatterSpan(
  text: string,
): SkillMdFrontMatterSpan | null {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== FENCE) return null;
  const end = lines.findIndex((line, index) =>
    index > 0 && line.trimEnd() === FENCE
  );
  if (end < 0) return null;
  const read = readSkillMdFrontMatter(text, SKILL_MD_FILE_NAME);
  return {
    endLine: end + 1,
    fields: read.parsed === null ? [] : Object.keys(read.parsed),
    readable: read.problems.length === 0,
  };
}

function templateProblems(
  lines: readonly string[],
  bodyStart: number,
): SkillMdProblem[] {
  const found: SkillMdProblem[] = [];
  SKILL_MD_TEMPLATE_SECTIONS.forEach((section) => {
    const at = lines.findIndex((line, index) =>
      index >= bodyStart && line.trimEnd() === "## " + section.heading
    );
    if (at < 0) return;
    const next = lines.findIndex((line, index) =>
      index > at && /^#{1,6}\s/.test(line)
    );
    const body = lines.slice(at + 1, next < 0 ? lines.length : next)
      .map((line) => line.trim()).filter((line) => line !== "");
    if (body.length > 0 && body.every((line) => TEMPLATE_LINES.has(line))) {
      found.push(make(
        "template_text",
        "todo",
        at + 1,
        "“" + section.heading + "” still has the template's example text.",
        { section: section.heading },
      ));
    }
  });
  return found;
}

export function checkSkillMd(
  text: string,
  options: SkillMdOptions = {},
): readonly SkillMdProblem[] {
  const read = readSkillMdFrontMatter(
    text,
    options.fileName ?? SKILL_MD_FILE_NAME,
  );
  if (read.problems.length > 0) return read.problems;
  const { frontMatter, bodyStart } = read;
  const fields = read.parsed ?? {};
  const lineOf = (key: string) => fieldLineOf(frontMatter, key);
  const nameSeverity: SkillMdSeverity = options.imported === true
    ? "warning"
    : "error";
  const found: SkillMdProblem[] = [];
  const nameState = textState(fields.name);
  if (nameState === "missing") {
    found.push(make(
      "name_missing",
      "error",
      lineOf("name"),
      "Add a name to the front matter, like name: release-notes.",
    ));
  } else if (nameState === "not_text") {
    found.push(make(
      "field_type",
      "error",
      lineOf("name"),
      "name must be one line of text.",
      { field: "name", shape: "line" },
    ));
  } else {
    const name = String(fields.name).trim();
    if (!NAME_PATTERN.test(name)) {
      found.push(make(
        "name_invalid",
        nameSeverity,
        lineOf("name"),
        "Use only lowercase letters, numbers and single hyphens.",
        { suggestion: validSkillName(name) ?? "" },
      ));
    }
    if (name.length > SKILL_NAME_MAX_LENGTH) {
      found.push(make(
        "name_too_long",
        nameSeverity,
        lineOf("name"),
        "The name is " + name.length + " characters. Use " +
          SKILL_NAME_MAX_LENGTH + " or fewer.",
        { count: name.length, limit: SKILL_NAME_MAX_LENGTH },
      ));
    }
    if (RESERVED_NAME_PATTERN.test(name)) {
      found.push(make(
        "name_reserved",
        "warning",
        lineOf("name"),
        "Claude.ai uploads refuse names that contain “claude” or “anthropic”.",
      ));
    }
    if (options.folder != null && options.folder !== name) {
      found.push(make(
        "name_folder",
        "warning",
        lineOf("name"),
        "The name differs from this skill's folder, " + options.folder +
          ". Tools that find skills by folder won't match them.",
        { folder: options.folder },
      ));
    }
  }
  const descriptionState = textState(fields.description);
  if (descriptionState === "missing") {
    found.push(make(
      "description_missing",
      "error",
      lineOf("description"),
      "Add a description to the front matter. Agents use it to decide when to use the skill.",
    ));
  } else if (descriptionState === "not_text") {
    found.push(make(
      "field_type",
      "error",
      lineOf("description"),
      "description must be one line of text.",
      { field: "description", shape: "line" },
    ));
  } else {
    const count = String(fields.description).trim().length;
    if (count > SKILL_DESCRIPTION_MAX_LENGTH) {
      found.push(make(
        "description_too_long",
        "error",
        lineOf("description"),
        "The description is " + count + " characters. Use " +
          SKILL_DESCRIPTION_MAX_LENGTH + " or fewer.",
        { count, limit: SKILL_DESCRIPTION_MAX_LENGTH },
      ));
    }
  }
  for (const [key, value] of Object.entries(fields)) {
    if (key === "name" || key === "description") continue;
    const line = lineOf(key);
    if (!STANDARD_FIELDS.has(key)) {
      const claudeCode = CLAUDE_CODE_FIELDS.has(key);
      found.push(make(
        claudeCode ? "field_claude_code" : "field_unknown",
        "warning",
        line,
        claudeCode
          ? key +
            " is a Claude Code field. Other tools ignore it, and Claude.ai uploads refuse the file."
          : key +
            " is not a standard field. Claude Code ignores it, and Claude.ai uploads refuse the file. Move it under metadata or remove it.",
        { field: key },
      ));
    } else if (key === "metadata") {
      if (!isPairs(value)) {
        found.push(make(
          "field_type",
          "error",
          line,
          "metadata must be key: value pairs whose values are text.",
          { field: key, shape: "pairs" },
        ));
      }
    } else if (key === "allowed-tools") {
      if (
        Array.isArray(value) && value.every((item) => typeof item === "string")
      ) {
        found.push(make(
          "allowed_tools_list",
          "warning",
          line,
          "allowed-tools is a list here. The standard wants one line of tool names separated by spaces; Claude Code reads both.",
          { field: key },
        ));
      } else if (typeof value !== "string") {
        found.push(make(
          "field_type",
          "error",
          line,
          "allowed-tools must be one line of text.",
          { field: key, shape: "line" },
        ));
      }
    } else if (typeof value !== "string") {
      found.push(make(
        "field_type",
        "error",
        line,
        key + " must be one line of text.",
        { field: key, shape: "line" },
      ));
    }
  }
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const count = text.endsWith("\n") ? lines.length - 1 : lines.length;
  if (count > SKILL_MD_ADVISED_LINES) {
    found.push(make(
      "skill_md_long",
      "warning",
      1,
      (options.fileName ?? SKILL_MD_FILE_NAME) + " has " + count +
        " lines. Agents read all of it each time, so keep it under " +
        SKILL_MD_ADVISED_LINES + " and move detail into files it links to.",
      { count, limit: SKILL_MD_ADVISED_LINES },
    ));
  }
  return [...found, ...templateProblems(lines, bodyStart)];
}

export type SkillMdFields = Readonly<{
  state: "ready" | "none" | "unreadable";
  name: string;
  description: string;
}>;

export function readSkillMdFields(text: string): SkillMdFields {
  const read = readSkillMdFrontMatter(text, SKILL_MD_FILE_NAME);
  if (read.problems.length > 0) {
    return {
      state: read.problems[0].code === "front_matter_missing"
        ? "none"
        : "unreadable",
      name: "",
      description: "",
    };
  }
  const fields = read.parsed ?? {};
  const shown = (value: unknown) => typeof value === "string" ? value : "";
  return {
    state: "ready",
    name: shown(fields.name),
    description: shown(fields.description),
  };
}

function plainScalar(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 ,.()/_'-]*$/.test(value) &&
    !/\s$/.test(value) && !/^(true|false|null|yes|no|on|off|~)$/i.test(value) &&
    !/^[0-9.]+$/.test(value);
}

function fieldLine(key: string, value: string): string {
  if (value === "") return key + ":";
  return key + ": " + (plainScalar(value) ? value : JSON.stringify(value));
}

function replaceField(
  frontMatter: readonly string[],
  key: string,
  replacement: string,
): string[] {
  const start = frontMatter.findIndex((line) =>
    line.startsWith(key + ":") || line.startsWith(key + " :")
  );
  if (start < 0) return [...frontMatter, replacement];
  let end = start + 1;
  while (
    end < frontMatter.length &&
    (/^[ \t-]/.test(frontMatter[end]) || frontMatter[end].trim() === "")
  ) end++;
  return [
    ...frontMatter.slice(0, start),
    replacement,
    ...frontMatter.slice(end),
  ];
}

function withFrontMatter(
  text: string,
  change: (frontMatter: readonly string[]) => string[],
): string {
  const read = readSkillMdFrontMatter(text, SKILL_MD_FILE_NAME);
  if (read.problems.length > 0) {
    if (read.problems[0].code !== "front_matter_missing") return text;
    return ["---", ...change([]), "---", "", text].join("\n");
  }
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  return [
    lines[0],
    ...change(read.frontMatter),
    ...lines.slice(read.bodyStart - 1),
  ].join("\n");
}

function withRequiredFields(frontMatter: readonly string[]): string[] {
  const has = (key: string) =>
    frontMatter.some((line) => line.startsWith(key + ":"));
  return [
    ...(has("name") ? [] : ["name:"]),
    ...frontMatter,
    ...(has("description") ? [] : ["description:"]),
  ];
}

export function writeSkillMdField(
  text: string,
  key: "name" | "description",
  value: string,
): string {
  return withFrontMatter(
    text,
    (frontMatter) =>
      replaceField(
        withRequiredFields(frontMatter),
        key,
        fieldLine(key, value),
      ),
  );
}

export function joinAllowedTools(text: string): string {
  const read = readSkillMdFrontMatter(text, SKILL_MD_FILE_NAME);
  const tools = read.parsed?.["allowed-tools"];
  if (!Array.isArray(tools)) return text;
  const joined = tools.filter((tool) => typeof tool === "string").join(" ");
  return withFrontMatter(
    text,
    (frontMatter) =>
      replaceField(
        frontMatter,
        "allowed-tools",
        fieldLine("allowed-tools", joined),
      ),
  );
}
