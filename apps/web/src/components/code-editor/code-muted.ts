import { type Extension } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

export function codeMutedLines(lines: readonly number[]): Extension {
  return EditorView.decorations.compute(["doc"], (state) =>
    Decoration.set(
      [...new Set(lines)]
        .filter((line) => line >= 1 && line <= state.doc.lines)
        .sort((a, b) => a - b)
        .map((line) =>
          Decoration.line({
            class: "ui-code-editor__muted italic text-muted-foreground",
          })
            .range(state.doc.line(line).from)
        ),
    ));
}
