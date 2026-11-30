import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { useEditorView } from "../use-editor-view.ts";
import "../collaboration.css";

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
    extensions,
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
    extensions,
    initialText,
    markedLines,
    onViewChange,
    placeholder,
    readOnly,
  });

  return (
    <div
      className="ui-document-editor"
      data-testid={testId}
      data-ui-component="documentEditor"
      data-variant="default"
      data-state={readOnly ? "readOnly" : "editable"}
      ref={host}
    />
  );
}
