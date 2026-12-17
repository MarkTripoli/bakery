import { codeLanguage } from "@/lib/code-language";

export type FileView =
  | Readonly<{ kind: "text" | "markdown" | "json" | "active" | "other" }>
  | Readonly<{ kind: "image" | "video" | "pdf"; blobType: string }>;

const ACTIVE_MEDIA_TYPES = new Set([
  "text/html",
  "text/xml",
  "text/xsl",
  "application/xml",
  "multipart/related",
  "message/rfc822",
]);

const BINARY_MEDIA_TYPES: ReadonlyMap<string, FileView> = new Map(
  ([
    ["image", "image/png"],
    ["image", "image/jpeg"],
    ["image", "image/gif"],
    ["image", "image/webp"],
    ["video", "video/webm"],
    ["video", "video/mp4"],
    ["pdf", "application/pdf"],
  ] as const).map(([kind, blobType]) =>
    [blobType, { kind, blobType }] as const
  ),
);

const TEXT_MEDIA_TYPES = new Set([
  "application/sql",
  "application/toml",
  "application/x-ndjson",
  "application/x-toml",
]);

const ACTIVE_EXTENSIONS = new Set([
  "htm",
  "html",
  "mht",
  "mhtml",
  "svg",
  "xht",
  "xhtml",
  "xml",
  "xsl",
  "xslt",
]);

const BINARY_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["webm", "video/webm"],
  ["mp4", "video/mp4"],
  ["pdf", "application/pdf"],
]);

const TEXT_EXTENSIONS = new Set(
  ("bash c cc cfg cjs conf cpp cs css csv cts diff go h hpp ini java js jsonl " +
    "jsx kt less log lua mjs mts ndjson patch php py rb rs scss sh sql svelte " +
    "swift toml ts tsv tsx txt vue yaml yml zsh").split(" "),
);

function viewOfMediaType(type: string): FileView | null {
  if (ACTIVE_MEDIA_TYPES.has(type) || type.endsWith("+xml")) {
    return { kind: "active" };
  }
  const binary = BINARY_MEDIA_TYPES.get(type);
  if (binary) return binary;
  if (type === "text/markdown" || type === "text/x-markdown") {
    return { kind: "markdown" };
  }
  if (type === "application/json" || type.endsWith("+json")) {
    return { kind: "json" };
  }
  if (
    type.startsWith("text/") || TEXT_MEDIA_TYPES.has(type) ||
    codeLanguage(type, "") !== "text"
  ) return { kind: "text" };
  return /^(image|video|audio)\//.test(type) ? { kind: "other" } : null;
}

function viewOfName(name: string): FileView {
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  if (ACTIVE_EXTENSIONS.has(extension)) return { kind: "active" };
  const blobType = BINARY_EXTENSIONS.get(extension);
  if (blobType) return BINARY_MEDIA_TYPES.get(blobType)!;
  if (extension === "md" || extension === "markdown") {
    return { kind: "markdown" };
  }
  if (extension === "json") return { kind: "json" };
  return { kind: TEXT_EXTENSIONS.has(extension) ? "text" : "other" };
}

export function fileViewOf(mediaType: string, name: string): FileView {
  const type = mediaType.split(";", 1)[0]!.trim().toLowerCase();
  const byName = viewOfName(name);
  if (
    type === "video/mp2t" ||
    (type === "text/plain" &&
      (byName.kind === "markdown" || byName.kind === "json"))
  ) return byName;
  return viewOfMediaType(type) ?? byName;
}

const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s{}[\],:"]+/g;
const JSON_FORMAT_MAX_DEPTH = 100;

export function formattedJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens: string[] = text.match(JSON_TOKEN) ?? [];
  const formatted: string[] = [];
  let depth = 0;
  const line = () => `\n${"  ".repeat(depth)}`;
  for (const [index, token] of tokens.entries()) {
    if (token === "{" || token === "[") {
      if (++depth > JSON_FORMAT_MAX_DEPTH) return null;
      const empty = tokens[index + 1] === "}" || tokens[index + 1] === "]";
      formatted.push(token, empty ? "" : line());
    } else if (token === "}" || token === "]") {
      depth--;
      const empty = tokens[index - 1] === "{" || tokens[index - 1] === "[";
      formatted.push(empty ? "" : line(), token);
    } else if (token === ",") formatted.push(token, line());
    else formatted.push(token === ":" ? ": " : token);
  }
  return formatted.join("");
}
