import {
  type EditorState,
  type Extension,
  StateField,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

export type CodeFold = {
  readonly endLine: number;
  readonly summary: string;
  readonly open: boolean;
  readonly showLabel: string;
  readonly hideLabel: string;
  readonly onToggle: () => void;
};

class FoldBar extends WidgetType {
  constructor(
    private readonly fold: CodeFold,
    private readonly toggle: () => void,
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof FoldBar &&
      other.fold.summary === this.fold.summary &&
      other.fold.open === this.fold.open &&
      other.fold.showLabel === this.fold.showLabel &&
      other.fold.hideLabel === this.fold.hideLabel;
  }

  override toDOM(): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "ui-code-fold";
    bar.dataset.open = String(this.fold.open);
    const summary = document.createElement("span");
    summary.className = "ui-code-fold__summary";
    summary.textContent = this.fold.summary;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ui-code-fold__toggle";
    button.setAttribute("aria-expanded", String(this.fold.open));
    button.textContent = this.fold.open
      ? this.fold.hideLabel
      : this.fold.showLabel;
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", this.toggle);
    bar.append(summary, button);
    return bar;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

function foldDecorations(
  state: EditorState,
  fold: CodeFold,
  toggle: () => void,
) {
  const end = Math.min(fold.endLine, state.doc.lines);
  const widget = new FoldBar(fold, toggle);
  return fold.open
    ? Decoration.set([
      Decoration.widget({ widget, block: true, side: -1 }).range(0),
    ])
    : Decoration.set([
      Decoration.replace({ widget, block: true }).range(
        0,
        state.doc.line(end).to,
      ),
    ]);
}

export function codeFold(fold: CodeFold, toggle: () => void): Extension {
  const field = StateField.define({
    create: (state) => foldDecorations(state, fold, toggle),
    update: (_, transaction) =>
      foldDecorations(transaction.state, fold, toggle),
    provide: (value) => EditorView.decorations.from(value),
  });
  return field;
}
