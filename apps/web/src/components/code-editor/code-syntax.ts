import { tagHighlighter, tags } from "@lezer/highlight";

export const SYNTAX_LITERAL =
  "ui-syntax-literal text-amber-700 dark:text-amber-300";

export const syntaxHighlighter = tagHighlighter([
  {
    tag: [tags.keyword, tags.propertyName, tags.tagName],
    class: "ui-syntax-key text-sky-700 dark:text-sky-300",
  },
  {
    tag: [tags.string, tags.url],
    class: "ui-syntax-string text-emerald-700 dark:text-emerald-300",
  },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom],
    class: SYNTAX_LITERAL,
  },
  {
    tag: [tags.comment, tags.meta],
    class: "ui-syntax-comment text-muted-foreground italic",
  },
  {
    tag: [tags.processingInstruction, tags.contentSeparator],
    class: "ui-syntax-marker text-muted-foreground",
  },
  {
    tag: tags.heading,
    class: "ui-syntax-heading font-semibold text-foreground",
  },
]);
