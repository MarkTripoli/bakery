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
import type { CodeLanguage } from "@/lib/code-language";
import { cn } from "@/lib/utils";
import { loadCodeLanguage } from "./load-language.ts";
import { syntaxHighlighter } from "./code-syntax.ts";
import { type CodeFold, codeFold } from "./code-fold.ts";
import { codeMarks } from "./code-marks.ts";
import { codeMutedLines } from "./code-muted.ts";
import { type CodeProblemMark, codeProblemMarks } from "./code-problems.ts";
import { yamlLiterals } from "./code-yaml-literals.ts";
import type { Extension } from "@codemirror/state";
import { codeEditorTheme, documentEditorTheme } from "./editor-theme.ts";
import { useEditorView } from "./use-editor-view.ts";

export type { CodeFold } from "./code-fold.ts";
export type { CodeProblemMark } from "./code-problems.ts";

export type DocumentEditorProps = {
  "aria-label": string;
  initialText?: string;
  readOnly?: boolean;
  placeholder?: string;
  extensions?: readonly Extension[];
  markedLines?: readonly number[];
  onViewChange?: (view: EditorView | null) => void;
  "data-testid"?: string;
};

export function DocumentEditor(
  {
    "aria-label": ariaLabel,
    extensions = [],
    initialText = "",
    markedLines,
    onViewChange,
    placeholder,
    readOnly = false,
    "data-testid": testId,
  }: DocumentEditorProps,
) {
  const { host } = useEditorView({
    ariaLabel,
    extensions: [documentEditorTheme, ...extensions],
    initialText,
    markedLines,
    onViewChange,
    placeholder,
    readOnly,
  });
  return (
    <div
      className={cn(
        "document-editor w-full max-w-3xl min-w-0 rounded-md border border-border text-foreground",
        readOnly ? "bg-muted" : "bg-background",
      )}
      data-slot="document-editor"
      data-state={readOnly ? "readOnly" : "editable"}
      data-testid={testId}
      ref={host}
    />
  );
}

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
      codeEditorTheme,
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
      className={cn(
        "w-full min-w-0 rounded-md border border-border bg-background text-foreground",
        !readOnly && "[&_.cm-scroller]:min-h-64",
      )}
      data-language={language}
      data-slot="code-editor"
      data-state={readOnly ? "readOnly" : "editable"}
      data-testid={testId}
      ref={host}
    />
  );
}
