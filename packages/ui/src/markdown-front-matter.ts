import { parse, stringify } from "yaml";

export type FrontMatterField = {
  readonly key: string;
  readonly value: string;
};

export type FrontMatterSplit =
  | { readonly kind: "none"; readonly body: string }
  | {
    readonly kind: "unread";
    readonly source: string;
    readonly body: string;
  }
  | {
    readonly kind: "fields";
    readonly fields: readonly FrontMatterField[];
    readonly body: string;
  };

const BLOCK = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const FIRST_FIELD = /^[A-Za-z0-9_-]+[ \t]*:/;
const MOST_CHARACTERS = 16_384;
const LEADING = ["name", "description"];

function readMapping(source: string): ReadonlyMap<unknown, unknown> | null {
  const value: unknown = parse(source, {
    logLevel: "error",
    mapAsMap: true,
    maxAliasCount: 0,
  });
  return value instanceof Map ? value : null;
}

function plain(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") return String(value).trim();
  if (Array.isArray(value) && value.every((item) => typeof item !== "object")) {
    return value.map(plain).join(", ");
  }
  return stringify(value).trim();
}

function rank(key: string) {
  const at = LEADING.indexOf(key);
  return at === -1 ? LEADING.length : at;
}

function fieldsOf(mapping: ReadonlyMap<unknown, unknown>): FrontMatterField[] {
  return [...mapping]
    .map(([key, value]) => ({ key: String(key), value: plain(value) }))
    .filter((field) => field.value !== "")
    .sort((a, b) =>
      rank(a.key) - rank(b.key) || a.key.localeCompare(b.key, "en")
    );
}

export function splitFrontMatter(text: string): FrontMatterSplit {
  const found = BLOCK.exec(text);
  const source = found?.[1]?.replaceAll("\r", "") ?? "";
  if (!found || !FIRST_FIELD.test(source)) return { kind: "none", body: text };
  const body = text.slice(found[0].length);
  const unread = { kind: "unread", source, body } as const;
  if (source.length > MOST_CHARACTERS) return unread;
  try {
    const mapping = readMapping(source);
    return mapping
      ? { kind: "fields", fields: fieldsOf(mapping), body }
      : unread;
  } catch {
    return unread;
  }
}
