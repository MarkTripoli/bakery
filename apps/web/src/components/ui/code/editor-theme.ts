import { EditorView } from "@codemirror/view";

const FOCUS_RING = "2px solid var(--shadcn-ring)";
const MONO = '"JetBrains Mono", ui-monospace, monospace';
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
  ".cm-line.document-editor__marked": { background: AMBER_SOFT },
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

export const documentEditorTheme = EditorView.theme({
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

export const codeEditorTheme = EditorView.theme({
  ...shared,
  "&": {
    ...shared["&"],
    fontFamily: MONO,
    fontSize: "0.8125rem",
    fontVariantLigatures: "none",
  },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.25rem" },
  ".cm-content": {
    caretColor: "var(--shadcn-foreground)",
    paddingBlock: "0.75rem",
  },
  ".cm-line": { paddingInline: "0.75rem" },
  ".cm-gutters": {
    background: "transparent",
    border: "none",
    color: "var(--shadcn-muted-foreground)",
  },
  ".cm-activeLineGutter": {
    background: "transparent",
    color: "var(--shadcn-foreground)",
  },
  ".cm-line.code-editor__muted": {
    color: "var(--shadcn-muted-foreground)",
    fontStyle: "italic",
  },
  ".code-editor__problem-gutter": { minInlineSize: "1.25rem" },
  ".code-editor__problem-gutter .cm-gutterElement": {
    display: "grid",
    placeItems: "center",
  },
  ".code-editor__glyph": {
    borderRadius: "9999px",
    display: "inline-grid",
    blockSize: "1rem",
    inlineSize: "1rem",
    placeItems: "center",
    fontSize: "0.75rem",
    lineHeight: "1rem",
    color: "var(--shadcn-background)",
  },
  '.code-editor__glyph[data-tone="danger"]': {
    background: "var(--shadcn-destructive)",
  },
  '.code-editor__glyph[data-tone="warning"]': {
    background: "var(--shadcn-warning)",
  },
  ".code-editor__tip": { display: "inline-grid" },
  ".code-editor__tip-trigger": {
    appearance: "none",
    background: "transparent",
    border: "none",
    borderRadius: "9999px",
    cursor: "pointer",
    display: "inline-grid",
    padding: "0",
  },
  ".code-editor__tip-trigger:focus-visible": {
    outline: FOCUS_RING,
    outlineOffset: "2px",
  },
  "@media (pointer: coarse)": {
    ".code-editor__problem-gutter": { minInlineSize: "2.75rem" },
    ".code-editor__tip-trigger": {
      marginBlock: "-0.75rem",
      minBlockSize: "2.75rem",
      minInlineSize: "2.75rem",
      placeContent: "center",
      placeItems: "center",
    },
  },
  ".code-editor__tip-content": {
    display: "none",
    flexDirection: "column",
    gap: "0.5rem",
    position: "fixed",
    zIndex: "50",
    padding: "0.5rem 0.75rem",
    borderRadius: "var(--shadcn-radius-md)",
    border: "1px solid var(--shadcn-border)",
    background: "var(--shadcn-popover)",
    color: "var(--shadcn-popover-foreground)",
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
    fontSize: "0.75rem",
    lineHeight: "1rem",
    boxShadow: "0 4px 12px rgb(0 0 0 / 0.12)",
  },
  '.code-editor__tip:hover .code-editor__tip-content, .code-editor__tip:focus-within .code-editor__tip-content, .code-editor__tip[data-open="true"] .code-editor__tip-content':
    { display: "flex" },
  '.code-editor__tip[data-dismissed="true"] .code-editor__tip-content': {
    display: "none",
  },
  ".code-editor__tip-problem": {
    display: "flex",
    flexDirection: "column",
    gap: "0.25rem",
  },
  ".code-editor__tip-where": { color: "var(--shadcn-muted-foreground)" },
  ".code-editor__tip-fix": {
    alignSelf: "start",
    background: "transparent",
    border: "1px solid var(--shadcn-border)",
    borderRadius: "var(--shadcn-radius-sm)",
    color: "var(--shadcn-foreground)",
    cursor: "pointer",
    font: "inherit",
    padding: "0.25rem 0.5rem",
  },
  '.code-editor__problem[data-tone="danger"]': {
    textDecoration: "underline wavy var(--shadcn-destructive)",
    textUnderlineOffset: "0.25rem",
  },
  '.code-editor__problem[data-tone="warning"]': {
    textDecoration: "underline dotted var(--shadcn-warning)",
    textUnderlineOffset: "0.25rem",
  },
  ".code-fold": {
    alignItems: "center",
    background: "var(--shadcn-muted)",
    borderBlockEnd: "1px solid var(--shadcn-border)",
    color: "var(--shadcn-muted-foreground)",
    display: "flex",
    flexWrap: "wrap",
    gap: "0.75rem",
    justifyContent: "space-between",
    padding: "0.5rem 0.75rem",
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
  },
  ".code-fold__summary": { minInlineSize: "0", overflowWrap: "anywhere" },
  ".code-fold__toggle": {
    background: "transparent",
    border: "none",
    color: "var(--shadcn-foreground)",
    cursor: "pointer",
    font: "inherit",
    fontWeight: "500",
    padding: "0.25rem 0.5rem",
    textDecoration: "underline",
  },
  ".code-fold__toggle:focus-visible": {
    outline: FOCUS_RING,
    outlineOffset: "2px",
  },
});
