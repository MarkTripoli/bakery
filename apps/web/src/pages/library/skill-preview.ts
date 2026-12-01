import {
  readSkillMdFrontMatter,
  SKILL_MD_FILE_NAME,
  skillMdFrontMatterSpan,
} from "@bakery/contracts/skill-md-rules";

export type SkillPreviewField = Readonly<{ key: string; value: string }>;

export type SkillPreviewParts = Readonly<{
  fields: readonly SkillPreviewField[];
  body: string;
}>;

const LEADING_KEYS = ["name", "description"];

function shown(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.map(shown).filter(Boolean).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function skillPreviewParts(text: string): SkillPreviewParts {
  const span = skillMdFrontMatterSpan(text);
  if (span === null) return { fields: [], body: text };
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const body = lines.slice(span.endLine).join("\n").replace(/^\n+/, "");
  const parsed = readSkillMdFrontMatter(text, SKILL_MD_FILE_NAME).parsed;
  if (parsed === null) return { fields: [], body };
  const rank = (key: string) => {
    const at = LEADING_KEYS.indexOf(key);
    return at < 0 ? LEADING_KEYS.length : at;
  };
  const fields = Object.entries(parsed)
    .map(([key, value]) => ({ key, value: shown(value) }))
    .filter((field) => field.value !== "")
    .sort((a, b) =>
      rank(a.key) - rank(b.key) ||
      (rank(a.key) === LEADING_KEYS.length ? a.key.localeCompare(b.key) : 0)
    );
  return { fields, body };
}
