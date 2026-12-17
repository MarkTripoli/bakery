import { createElement, Fragment, type ReactNode } from "react";
import { splitMarks } from "../../../lib/code-diff.ts";

export const INVISIBLE_MARK =
  "invisible-mark whitespace-nowrap rounded-sm border border-border bg-amber-500/15 px-1 not-italic text-foreground";

export function markedNodes(text: string, key?: number | string): ReactNode {
  const parts = splitMarks(text);
  if (!parts.some((part) => part.mark)) return text;
  return createElement(
    Fragment,
    { key },
    ...parts.map((part, index) =>
      part.mark
        ? createElement(
          "span",
          { className: INVISIBLE_MARK, "data-mark": "", key: index },
          part.text,
        )
        : part.text
    ),
  );
}
