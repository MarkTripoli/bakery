import { createElement, type ReactNode, useEffect, useState } from "react";
import { highlightCode } from "@lezer/highlight";
import { codeLanguageNamed } from "@/lib/code-language";
import { loadCodeLanguage } from "@/components/code-editor/load-code-language";
import { syntaxHighlighter } from "@/components/code-editor/code-syntax";
import { withoutTransportReturns } from "@/lib/code-diff";
import { markedNodes } from "./invisible-marks.ts";

type Highlighted = {
  readonly text: string;
  readonly language: string;
  readonly nodes: readonly ReactNode[];
};

export function useHighlightedCode(text: string, language: string): ReactNode {
  const shown = withoutTransportReturns(text);
  const [done, setDone] = useState<Highlighted | null>(null);
  useEffect(() => {
    let current = true;
    void loadCodeLanguage(codeLanguageNamed(language)).then((loaded) => {
      if (!current || loaded === null) return;
      const nodes: ReactNode[] = [];
      highlightCode(
        shown,
        loaded.parser.parse(shown),
        syntaxHighlighter,
        (chunk, classes) => {
          nodes.push(
            classes === "" ? markedNodes(chunk, nodes.length) : createElement(
              "span",
              { className: classes, key: nodes.length },
              markedNodes(chunk),
            ),
          );
        },
        () => nodes.push("\n"),
      );
      setDone({ text, language, nodes });
    });
    return () => {
      current = false;
    };
  }, [shown, text, language]);
  return done?.text === text && done.language === language
    ? done.nodes
    : markedNodes(shown);
}
