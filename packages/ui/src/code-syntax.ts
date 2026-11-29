import { tagHighlighter, tags } from "@lezer/highlight";

export const syntaxHighlighter = tagHighlighter([
  {
    tag: [tags.keyword, tags.propertyName, tags.tagName],
    class: "ui-syntax-key",
  },
  { tag: [tags.string, tags.url], class: "ui-syntax-string" },
  {
    tag: [tags.number, tags.bool, tags.null, tags.atom],
    class: "ui-syntax-literal",
  },
  { tag: [tags.comment, tags.meta], class: "ui-syntax-comment" },
  {
    tag: [tags.processingInstruction, tags.contentSeparator],
    class: "ui-syntax-marker",
  },
  { tag: tags.heading, class: "ui-syntax-heading" },
]);
