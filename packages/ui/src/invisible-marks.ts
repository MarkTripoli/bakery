import { createElement, Fragment, type ReactNode } from "react";
import { splitMarks } from "./code-diff.ts";

export function markedNodes(text: string): ReactNode {
  const parts = splitMarks(text);
  if (!parts.some((part) => part.mark)) return text;
  return createElement(
    Fragment,
    null,
    ...parts.map((part, index) =>
      part.mark
        ? createElement(
          "span",
          { className: "ui-invisible-mark", "data-mark": "", key: index },
          part.text,
        )
        : part.text
    ),
  );
}
