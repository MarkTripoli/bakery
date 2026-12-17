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
import type { Extension } from "@codemirror/state";
import { buttonVariants } from "@/components/ui/button";
import type { CodeLanguage } from "@/lib/code-language";
import { cn } from "@/lib/utils";
import { type CodeFold, codeFold } from "./code-fold";
import { codeMarks } from "./code-marks";
import { codeMutedLines } from "./code-muted";
import { type CodeProblemMark, codeProblemMarks } from "./code-problems";
import { syntaxHighlighter } from "./code-syntax";
import { yamlLiterals } from "./code-yaml-literals";
import { loadCodeLanguage } from "./load-code-language";
import { useEditorView } from "./use-editor-view";

export type { CodeFold } from "./code-fold";
export type { CodeProblemMark } from "./code-problems";

export type CodeEditorProps = {
  "aria-label": string;
  initialText?: string;
  readOnly?: boolean;
  placeholder?: string;
  extensions?: readonly Extension[];
  markedLines?: readonly number[];
  onViewChange?: (view: EditorView | null) => void;
  "data-testid"?: string;
  language: CodeLanguage;
  lineNumbers?: boolean;
  problems?: readonly CodeProblemMark[];
  fold?: CodeFold;
  mutedLines?: readonly number[];
  onProblemFix?: (id: string) => void;
  wrap?: boolean;
};

const INDENT = "  ";
const FOLD_TOGGLE = buttonVariants({ variant: "link", size: "xs" });
const PROBLEM_FIX = buttonVariants({ variant: "outline", size: "xs" });

const codeEditorTheme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "var(--font-mono)",
    fontSize: "0.875rem",
    fontVariantLigatures: "none",
  },
  "&.cm-focused": {
    outline: "2px solid var(--ring)",
    outlineOffset: "2px",
  },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.25rem" },
  ".cm-content": { caretColor: "var(--foreground)", paddingBlock: "0.75rem" },
  ".cm-line": { paddingInline: "0.75rem" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    border: "none",
    color: "var(--muted-foreground)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--foreground)",
  },
  ".ui-code-editor__problem-gutter": { minWidth: "1.25rem" },
  ".ui-code-editor__problem-gutter .cm-gutterElement": {
    display: "grid",
    placeItems: "center",
  },
});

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
        fold === undefined
          ? []
          : codeFold(fold, () => toggleRef.current?.(), FOLD_TOGGLE),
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
          PROBLEM_FIX,
        ),
      ),
    });
  }, [problemKey, view]);

  return (
    <div
      className={cn(
        "ui-code-editor w-full min-w-0 rounded-md border border-border bg-background text-foreground",
        !readOnly && "[&_.cm-scroller]:min-h-64",
      )}
      data-language={language}
      data-testid={testId}
      data-ui-component="codeEditor"
      data-variant="default"
      data-state={readOnly ? "readOnly" : "editable"}
      ref={host}
    />
  );
}
