import type { Token } from "markdown-it";
import { markdownParser } from "./markdown-parser.ts";

export { MOST_NESTING } from "./markdown-parser.ts";

export type MarkdownInline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "break" }
  | {
    readonly kind: "strong" | "emphasis" | "struck";
    readonly content: readonly MarkdownInline[];
  }
  | {
    readonly kind: "link";
    readonly href: string;
    readonly content: readonly MarkdownInline[];
  }
  | {
    readonly kind: "image";
    readonly alt: string;
    readonly address: string;
    readonly href?: string;
  };

export type MarkdownCell = {
  readonly text: string;
  readonly content: readonly MarkdownInline[];
};

export type MarkdownBlock =
  | ({ readonly kind: "paragraph" } & MarkdownCell)
  | ({ readonly kind: "heading"; readonly level: number } & MarkdownCell)
  | { readonly kind: "rule" }
  | { readonly kind: "code"; readonly language: string; readonly text: string }
  | { readonly kind: "html"; readonly text: string }
  | { readonly kind: "overflow"; readonly text: string }
  | {
    readonly kind: "table";
    readonly header: readonly MarkdownCell[];
    readonly rows: readonly (readonly MarkdownCell[])[];
  }
  | {
    readonly kind: "list";
    readonly ordered: boolean;
    readonly start: number;
    readonly items: readonly (readonly MarkdownBlock[])[];
  }
  | { readonly kind: "quote"; readonly blocks: readonly MarkdownBlock[] };

export const MOST_TABLE_CELLS = 5_000;

const MOST_COLUMNS = 50;
const LINK_TARGET = /^(https?:\/\/|mailto:|#)/i;

const parser = markdownParser();

type Branch = { readonly token: Token; readonly branches: Branch[] };

const MARK = /^(em|strong|s)_(open|close)$/;
const MOST_MARKS = 32;

function asTyped(token: Token): Token {
  token.type = "text";
  token.content = token.markup;
  token.nesting = 0;
  return token;
}

function tree(tokens: readonly Token[]): Branch[] {
  const root: Branch[] = [];
  const open = [root];
  let flattened = 0;
  for (const raw of tokens) {
    const mark = MARK.test(raw.type);
    const deep = mark && raw.nesting > 0 && open.length > MOST_MARKS;
    const matched = mark && raw.nesting < 0 && flattened > 0;
    if (deep) flattened++;
    if (matched) flattened--;
    const token = deep || matched ? asTyped(raw) : raw;
    if (token.nesting < 0) {
      open.pop();
      continue;
    }
    const branch: Branch = { token, branches: [] };
    open.at(-1)!.push(branch);
    if (token.nesting > 0) open.push(branch.branches);
  }
  return root;
}

const words = (text: string): MarkdownInline => ({ kind: "text", text });

function joined(nodes: readonly MarkdownInline[]): MarkdownInline[] {
  const merged: MarkdownInline[] = [];
  for (const node of nodes) {
    const last = merged.at(-1);
    if (node.kind === "text" && last?.kind === "text") {
      merged[merged.length - 1] = words(last.text + node.text);
    } else if (node.kind !== "text" || node.text) merged.push(node);
  }
  return merged;
}

function link({ token, branches }: Branch): MarkdownInline[] {
  const href = String(token.attrGet("href") ?? "");
  const content = inlines(branches);
  const [only] = content;
  const picture = content.length === 1 && only?.kind === "image" ? only : null;
  if (LINK_TARGET.test(href)) {
    return [
      picture ? { ...picture, href } : { kind: "link", href, content },
    ];
  }
  if (picture) return [picture];
  if (token.markup === "autolink") {
    return [words("<"), ...content, words(">")];
  }
  return [
    words("["),
    ...content,
    words(`](${parser.normalizeLinkText(href)})`),
  ];
}

function inline(branch: Branch): MarkdownInline[] {
  const { token, branches } = branch;
  switch (token.type) {
    case "softbreak":
      return [words("\n")];
    case "hardbreak":
      return [{ kind: "break" }];
    case "code_inline":
      return [{ kind: "code", text: token.content }];
    case "strong_open":
      return [{ kind: "strong", content: inlines(branches) }];
    case "em_open":
      return [{ kind: "emphasis", content: inlines(branches) }];
    case "s_open":
      return [{ kind: "struck", content: inlines(branches) }];
    case "link_open":
      return link(branch);
    case "image":
      return [{
        kind: "image",
        alt: parser.renderer.renderInlineAsText(
          token.children ?? [],
          parser.options,
          {},
        ),
        address: parser.normalizeLinkText(String(token.attrGet("src") ?? "")),
      }];
    default:
      return [words(token.content)];
  }
}

function inlines(branches: readonly Branch[]): MarkdownInline[] {
  return joined(branches.flatMap(inline));
}

function cell(branches: readonly Branch[]): MarkdownCell {
  const token = branches[0]?.token;
  return {
    text: token?.content ?? "",
    content: inlines(tree(token?.children ?? [])),
  };
}

type Reading = { readonly lines: readonly string[]; cells: number };

function table({ token, branches }: Branch, reading: Reading) {
  const [head, body] = branches;
  const header = head?.branches[0]?.branches.map((one) => cell(one.branches)) ??
    [];
  const [from, to] = token.map ?? [0, 0];
  const written = (start: number): MarkdownBlock => ({
    kind: "overflow",
    text: reading.lines.slice(start, to).join("\n"),
  });
  if (header.length > MOST_COLUMNS || header.length > reading.cells) {
    return [written(from)];
  }
  const all = body?.branches ?? [];
  const room = Math.floor(reading.cells / header.length) - 1;
  const rows = all.slice(0, room).map((row) =>
    row.branches.map((one) => cell(one.branches))
  );
  reading.cells -= header.length * (rows.length + 1);
  const shown: MarkdownBlock = { kind: "table", header, rows };
  const cut = all[rows.length]?.token.map?.[0];
  return cut === undefined ? [shown] : [shown, written(cut)];
}

function block(branch: Branch, reading: Reading): MarkdownBlock[] {
  const { token, branches } = branch;
  const text = token.content.replace(/\n$/, "");
  switch (token.type) {
    case "paragraph_open":
      return [{ kind: "paragraph", ...cell(branches) }];
    case "heading_open":
      return [{
        kind: "heading",
        level: Number(token.tag.slice(1)),
        ...cell(branches),
      }];
    case "hr":
      return [{ kind: "rule" }];
    case "fence":
    case "code_block":
      return [{
        kind: "code",
        language: token.info.trim().split(/\s+/)[0]!.toLowerCase(),
        text,
      }];
    case "html_text":
      return [{ kind: "html", text }];
    case "blockquote_open":
      return [{ kind: "quote", blocks: blocks(branches, reading) }];
    case "bullet_list_open":
    case "ordered_list_open":
      return [{
        kind: "list",
        ordered: token.type === "ordered_list_open",
        start: Number(token.attrGet("start") ?? 1),
        items: branches.map((item) => blocks(item.branches, reading)),
      }];
    case "table_open":
      return table(branch, reading);
    default:
      return text ? [{ kind: "paragraph", text, content: [words(text)] }] : [];
  }
}

function blocks(
  branches: readonly Branch[],
  reading: Reading,
): MarkdownBlock[] {
  return branches.flatMap((branch) => block(branch, reading));
}

export function markdownBlocks(text: string): MarkdownBlock[] {
  const source = text.replace(/\r\n?/g, "\n");
  return blocks(tree(parser.parse(source, {})), {
    lines: source.split("\n"),
    cells: MOST_TABLE_CELLS,
  });
}
