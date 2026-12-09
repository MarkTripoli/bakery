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
import { type CodeFold, codeFold } from "../code-fold.ts";
import { codeMarks } from "../code-marks.ts";
import { codeMutedLines } from "../code-muted.ts";
import { type CodeProblemMark, codeProblemMarks } from "../code-problems.ts";
import { yamlLiterals } from "../code-yaml-literals.ts";
import type { DocumentEditorProps } from "../molecules/DocumentEditor.tsx";
import { useEditorView } from "../use-editor-view.ts";
import "../code.css";

export type CodeEditorProps = DocumentEditorProps & {
  language: CodeLanguage;
  lineNumbers?: boolean;
  problems?: readonly CodeProblemMark[];
  fold?: CodeFold;
  mutedLines?: readonly number[];
  onProblemFix?: (id: string) => void;
  wrap?: boolean;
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
    fold,
    initialText = "",
    language,
    lineNumbers = true,
    markedLines,
    mutedLines = [],
    onProblemFix,
    onViewChange,
    placeholder,
    problems = [],
    readOnly = false,
    wrap = true,
    "data-testid": testId,
  }: CodeEditorProps,
) {
  const syntax = useRef(new Compartment());
  const problemMarks = useRef(new Compartment());
  const foldSlot = useRef(new Compartment());
  const mutedSlot = useRef(new Compartment());
  const problemKey = JSON.stringify(problems);
  const foldKey = JSON.stringify(
    fold === undefined ? null : [
      fold.endLine,
      fold.summary,
      fold.open,
      fold.showLabel,
      fold.hideLabel,
    ],
  );
  const mutedKey = mutedLines.join(",");
  const toggleRef = useRef(fold?.onToggle);
  useEffect(() => {
    toggleRef.current = fold?.onToggle;
  }, [fold?.onToggle]);
  const fixRef = useRef(onProblemFix);
  useEffect(() => {
    fixRef.current = onProblemFix;
  }, [onProblemFix]);
  const { host, view } = useEditorView({
    ariaLabel,
    extensions: [
      problemMarks.current.of([]),
      foldSlot.current.of([]),
      mutedSlot.current.of([]),
      lineNumbers ? [lineNumberGutter(), highlightActiveLineGutter()] : [],
      history(),
      keymap.of([
        { key: "Tab", run: addIndent, shift: indentLess },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      syntaxHighlighting(syntaxHighlighter),
      codeMarks(),
      yamlLiterals,
      syntax.current.of([]),
      ...extensions,
    ],
    initialText,
    markedLines,
    onViewChange,
    placeholder,
    readOnly,
    wrap,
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
      effects: foldSlot.current.reconfigure(
        fold === undefined ? [] : codeFold(fold, () => toggleRef.current?.()),
      ),
    });
  }, [foldKey, view]);

  useEffect(() => {
    view.current?.dispatch({
      effects: mutedSlot.current.reconfigure(
        codeMutedLines(mutedKey === "" ? [] : mutedKey.split(",").map(Number)),
      ),
    });
  }, [mutedKey, view]);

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
