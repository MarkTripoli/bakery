import { useEffect, useRef } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
} from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { Compartment } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLineGutter,
  keymap,
  lineNumbers as lineNumberGutter,
} from "@codemirror/view";
import { type CodeLanguage, loadCodeLanguage } from "../code-language.ts";
import { syntaxHighlighter } from "../code-syntax.ts";
import { type CodeProblemMark, codeProblemMarks } from "../code-problems.ts";
import { yamlLiterals } from "../code-yaml-literals.ts";
import type { DocumentEditorProps } from "../molecules/DocumentEditor.tsx";
import { useEditorView } from "../use-editor-view.ts";
import "../code.css";

export type CodeEditorProps = DocumentEditorProps & {
  language: CodeLanguage;
  lineNumbers?: boolean;
  problems?: readonly CodeProblemMark[];
  onProblemFix?: (id: string) => void;
};

const INDENT = "  ";

function addIndent(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  if (view.state.selection.ranges.some((range) => !range.empty)) {
    return indentMore(view);
  }
  view.dispatch(view.state.update(view.state.replaceSelection(INDENT), {
    scrollIntoView: true,
    userEvent: "input",
  }));
  return true;
}

export function CodeEditor(
  {
    "aria-label": ariaLabel,
    extensions = [],
    initialText = "",
    language,
    lineNumbers = true,
    markedLines,
    onProblemFix,
    onViewChange,
    placeholder,
    problems = [],
    readOnly = false,
    "data-testid": testId,
  }: CodeEditorProps,
) {
  const syntax = useRef(new Compartment());
  const problemMarks = useRef(new Compartment());
  const problemKey = JSON.stringify(problems);
  const fixRef = useRef(onProblemFix);
  useEffect(() => {
    fixRef.current = onProblemFix;
  }, [onProblemFix]);
  const { host, view } = useEditorView({
    ariaLabel,
    extensions: [
      problemMarks.current.of([]),
      lineNumbers ? [lineNumberGutter(), highlightActiveLineGutter()] : [],
      history(),
      keymap.of([
        { key: "Tab", run: addIndent, shift: indentLess },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      syntaxHighlighting(syntaxHighlighter),
      yamlLiterals,
      syntax.current.of([]),
      ...extensions,
    ],
    initialText,
    markedLines,
    onViewChange,
    placeholder,
    readOnly,
  });

  useEffect(() => {
    let current = true;
    void loadCodeLanguage(language).then((loaded) => {
      if (!current) return;
      view.current?.dispatch({
        effects: syntax.current.reconfigure(loaded ?? []),
      });
    });
    return () => {
      current = false;
    };
  }, [language, view]);

  useEffect(() => {
    view.current?.dispatch({
      effects: problemMarks.current.reconfigure(
        codeProblemMarks(
          JSON.parse(problemKey) as readonly CodeProblemMark[],
          (id) => fixRef.current?.(id),
        ),
      ),
    });
  }, [problemKey, view]);

  return (
    <div
      className="ui-code-editor"
      data-language={language}
      data-testid={testId}
      data-ui-component="codeEditor"
      data-variant="default"
      data-state={readOnly ? "readOnly" : "editable"}
      ref={host}
    />
  );
}
