import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { cn } from "@/lib/utils";
import { useEditorView } from "@/components/code-editor/use-editor-view";

const FOCUS_RING = "2px solid var(--shadcn-ring)";
const AMBER_SOFT =
  "color-mix(in oklch, var(--shadcn-warning) 15%, transparent)";

const PRESENCE = Object.fromEntries(
  [1, 2, 3, 4, 5, 6].flatMap((color) => [
    [
      `.document-editor__caret[data-presence-color="${color}"]`,
      { borderInlineStartColor: `var(--color-presence-${color})` },
    ],
    [
      `.document-editor__caret[data-presence-color="${color}"] .document-editor__caret-label`,
      { background: `var(--color-presence-${color})` },
    ],
    [
      `.document-editor__peer-selection[data-presence-color="${color}"]`,
      {
        background: `var(--color-presence-${color}-surface)`,
        borderBlockEndColor: `var(--color-presence-${color})`,
      },
    ],
  ]),
);

const shared = {
  "&": { background: "transparent", color: "inherit" },
  "&.cm-focused": { outline: FOCUS_RING, outlineOffset: "2px" },
  ".cm-placeholder": { color: "var(--shadcn-muted-foreground)" },
  ".cm-line.ui-document-editor__marked": { background: AMBER_SOFT },
  ".invisible-mark": {
    paddingInline: "0.25rem",
    border: "1px solid var(--shadcn-border)",
    borderRadius: "var(--shadcn-radius-sm)",
    background: AMBER_SOFT,
    color: "var(--shadcn-foreground)",
    fontStyle: "normal",
    whiteSpace: "nowrap",
  },
};

const documentEditorTheme = EditorView.theme({
  ...shared,
  "&": {
    ...shared["&"],
    fontSize: "0.875rem",
  },
  ".cm-scroller": {
    fontFamily: "inherit",
    minBlockSize: "16rem",
    overflowWrap: "anywhere",
  },
  ".cm-content": {
    caretColor: "var(--shadcn-foreground)",
    padding: "1.5rem 1rem 0.75rem",
  },
  ".cm-line": { padding: "0" },
  ".document-editor__suggested": {
    background: AMBER_SOFT,
    borderRadius: "var(--shadcn-radius-sm)",
    outline: "2px solid var(--shadcn-warning)",
  },
  ".document-editor__caret": {
    borderInlineStart: "2px solid var(--shadcn-foreground)",
    marginInlineStart: "-2px",
    pointerEvents: "none",
    position: "relative",
  },
  ".document-editor__caret-label": {
    background: "var(--shadcn-foreground)",
    borderRadius: "var(--shadcn-radius-sm)",
    color: "var(--shadcn-background)",
    fontSize: "0.75rem",
    insetBlockEnd: "100%",
    insetInlineStart: "-2px",
    maxInlineSize: "10rem",
    overflow: "hidden",
    paddingInline: "0.25rem",
    position: "absolute",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  '.document-editor__caret[data-flip="true"] .document-editor__caret-label': {
    insetInlineEnd: "-2px",
    insetInlineStart: "auto",
  },
  "@media (max-width: 743px)": {
    ".document-editor__caret-label": { display: "none" },
  },
  ".document-editor__peer-selection": {
    background: "var(--shadcn-muted)",
    borderBlockEnd: "2px solid var(--shadcn-foreground)",
  },
  ...PRESENCE,
});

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
