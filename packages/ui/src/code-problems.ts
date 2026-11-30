import type { Extension } from "@codemirror/state";
import { Decoration, EditorView, gutter, GutterMarker } from "@codemirror/view";

export type CodeProblemMark = {
  readonly line: number;
  readonly column?: number | null;
  readonly endColumn?: number | null;
  readonly tone: "danger" | "warning";
};

class ProblemGlyph extends GutterMarker {
  constructor(private readonly tone: CodeProblemMark["tone"]) {
    super();
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof ProblemGlyph && other.tone === this.tone;
  }

  override toDOM(): Node {
    const glyph = document.createElement("span");
    glyph.className = "ui-code-editor__glyph";
    glyph.dataset.tone = this.tone;
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = this.tone === "danger" ? "✕" : "▲";
    return glyph;
  }
}

export function codeProblemMarks(
  problems: readonly CodeProblemMark[],
): Extension {
  if (problems.length === 0) return [];
  const toneOf = (line: number): CodeProblemMark["tone"] | null => {
    const here = problems.filter((problem) => problem.line === line);
    if (here.length === 0) return null;
    return here.some((problem) => problem.tone === "danger")
      ? "danger"
      : "warning";
  };
  return [
    gutter({
      class: "ui-code-editor__problem-gutter",
      initialSpacer: () => new ProblemGlyph("danger"),
      lineMarker: (view, block) => {
        const tone = toneOf(view.state.doc.lineAt(block.from).number);
        return tone === null ? null : new ProblemGlyph(tone);
      },
    }),
    EditorView.decorations.compute(["doc"], (state) =>
      Decoration.set(
        problems.flatMap((problem) => {
          if (problem.line < 1 || problem.line > state.doc.lines) return [];
          const line = state.doc.line(problem.line);
          const start = line.from +
            Math.min(Math.max((problem.column ?? 1) - 1, 0), line.length);
          const end = problem.endColumn == null ? line.to : line.from +
            Math.min(Math.max(problem.endColumn - 1, 0), line.length);
          const from = end > start ? start : line.from;
          const to = end > start ? end : line.to;
          if (to <= from) return [];
          return [
            Decoration.mark({
              class: "ui-code-editor__problem",
              attributes: { "data-tone": problem.tone },
            }).range(from, to),
          ];
        }),
        true,
      )),
  ];
}
