import {
  EditorState,
  type Extension,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
} from "@codemirror/view";

export type CodeFold = {
  readonly endLine: number;
  readonly summary: string;
  readonly open: boolean;
  readonly showLabel: string;
  readonly hideLabel: string;
  readonly onToggle: () => void;
};

class FoldBar extends WidgetType {
  private readonly fold: CodeFold;
  private readonly toggle: () => void;
  private readonly toggleClassName: string;
  constructor(
    fold: CodeFold,
    toggle: () => void,
    toggleClassName: string,
  ) {
    super();
    this.fold = fold;
    this.toggle = toggle;
    this.toggleClassName = toggleClassName;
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
    bar.className =
      "ui-code-fold flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted px-3 py-2 text-muted-foreground";
    bar.dataset.open = String(this.fold.open);
    const summary = document.createElement("span");
    summary.className =
      "ui-code-fold__summary min-w-0 text-sm [overflow-wrap:anywhere]";
    summary.textContent = this.fold.summary;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `ui-code-fold__toggle ${this.toggleClassName}`;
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

type FoldState = {
  readonly open: boolean;
  readonly decorations: DecorationSet;
};

const revealFold = StateEffect.define<boolean>();

function foldEnd(state: EditorState, fold: CodeFold) {
  return state.doc.line(Math.min(fold.endLine, state.doc.lines)).to;
}

function foldDecorations(
  state: EditorState,
  fold: CodeFold,
  open: boolean,
  toggle: () => void,
  toggleClassName: string,
): DecorationSet {
  const widget = new FoldBar({ ...fold, open }, toggle, toggleClassName);
  return open
    ? Decoration.set([
      Decoration.widget({ widget, block: true, side: -1 }).range(0),
    ])
    : Decoration.set([
      Decoration.replace({ widget, block: true }).range(
        0,
        foldEnd(state, fold),
      ),
    ]);
}

export function codeFold(
  fold: CodeFold,
  toggle: () => void,
  toggleClassName: string,
): Extension {
  const field = StateField.define<FoldState>({
    create: (state) => ({
      open: fold.open,
      decorations: foldDecorations(
        state,
        fold,
        fold.open,
        toggle,
        toggleClassName,
      ),
    }),
    update: (value, transaction) => {
      const revealed = transaction.effects.some((effect) =>
        effect.is(revealFold)
      );
      const open = value.open || revealed;
      if (open !== value.open || (open && transaction.docChanged)) {
        return {
          open,
          decorations: foldDecorations(
            transaction.state,
            fold,
            open,
            toggle,
            toggleClassName,
          ),
        };
      }
      if (!transaction.docChanged) return value;
      const folded = foldEnd(transaction.startState, fold);
      return {
        open,
        decorations: transaction.changes.touchesRange(0, folded) === false
          ? value.decorations.map(transaction.changes)
          : Decoration.none,
      };
    },
    provide: (value) =>
      EditorView.decorations.from(value, (state) => state.decorations),
  });
  const revealOnSelect = EditorState.transactionExtender.of((transaction) => {
    const value = transaction.startState.field(field, false);
    if (value === undefined || value.open) return null;
    const selection = transaction.newSelection.main;
    return !selection.empty && selection.from < foldEnd(transaction.state, fold)
      ? { effects: revealFold.of(true) }
      : null;
  });
  const tellToggle = EditorView.updateListener.of((update) => {
    if (
      update.transactions.some((transaction) =>
        transaction.effects.some((effect) => effect.is(revealFold))
      )
    ) {
      toggle();
    }
  });
  return [field, revealOnSelect, tellToggle];
}
