import { createElement, type ReactNode, useEffect, useState } from "react";
import { highlightCode } from "@lezer/highlight";
import { codeLanguageNamed, loadCodeLanguage } from "./code-language.ts";
import { syntaxHighlighter } from "./code-syntax.ts";
import { markedNodes } from "./invisible-marks.ts";

type Highlighted = {
  readonly text: string;
  readonly language: string;
  readonly nodes: readonly ReactNode[];
};

export function useHighlightedCode(text: string, language: string): ReactNode {
  const [done, setDone] = useState<Highlighted | null>(null);
  useEffect(() => {
    let current = true;
    void loadCodeLanguage(codeLanguageNamed(language)).then((loaded) => {
      if (!current || loaded === null) return;
      const nodes: ReactNode[] = [];
      highlightCode(
        text,
        loaded.parser.parse(text),
        syntaxHighlighter,
        (chunk, classes) => {
          nodes.push(
            classes === "" ? markedNodes(chunk) : createElement(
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
  }, [text, language]);
  return done?.text === text && done.language === language
    ? done.nodes
    : markedNodes(text);
}
