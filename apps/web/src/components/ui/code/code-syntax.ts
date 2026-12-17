import { tagHighlighter, tags } from "@lezer/highlight";

export const syntaxHighlighter = tagHighlighter([
  {
    tag: [tags.keyword, tags.propertyName, tags.tagName],
    class: "syntax-key text-(--color-syntax-key)",
  },
  {
    tag: [tags.string, tags.url],
    class: "syntax-string text-(--color-syntax-string)",
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom],
    class: "syntax-literal text-(--color-syntax-literal)",
  },
  {
    tag: [tags.comment, tags.meta],
    class: "syntax-comment text-(--color-syntax-comment) italic",
  },
  {
    tag: [tags.processingInstruction, tags.contentSeparator],
    class: "syntax-marker text-(--color-syntax-comment)",
  },
  { tag: tags.heading, class: "syntax-heading font-semibold text-foreground" },
]);

export const BLOCK_SYNTAX_TONES =
  "[&_.syntax-key]:text-(--color-syntax-block-key) [&_.syntax-string]:text-(--color-syntax-block-string) [&_.syntax-literal]:text-(--color-syntax-block-literal) [&_.syntax-heading]:text-(--color-syntax-foreground) [&_.syntax-comment]:text-(--color-syntax-block-comment) [&_.syntax-marker]:text-(--color-syntax-block-comment) [&_.invisible-mark]:text-(--color-syntax-foreground)";
