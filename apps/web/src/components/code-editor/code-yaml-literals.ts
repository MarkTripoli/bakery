import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { SYNTAX_LITERAL } from "./code-syntax";

const PLAIN_VALUE =
  /^(?:true|false|null|~|[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)$/i;
const MARK = Decoration.mark({ class: SYNTAX_LITERAL });

function literalsIn(view: EditorView): DecorationSet {
  const found = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== "Literal" || node.node.parent?.name === "Key") return;
        if (PLAIN_VALUE.test(view.state.sliceDoc(node.from, node.to))) {
          found.add(node.from, node.to, MARK);
        }
      },
    });
  }
  return found.finish();
}

export const yamlLiterals = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = literalsIn(view);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged || update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) this.decorations = literalsIn(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
