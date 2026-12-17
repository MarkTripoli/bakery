import type { Extension, Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  ViewPlugin,
} from "@codemirror/view";
import { type ProblemDirection, problemIndexFrom } from "./code-problem-order";

export type CodeProblemMark = {
  readonly id?: string;
  readonly where?: string;
  readonly sentence?: string;
  readonly fixLabel?: string;
  readonly line: number;
  readonly column?: number | null;
  readonly endColumn?: number | null;
  readonly tone: "danger" | "warning";
};

let tipCount = 0;

type TipProblem = Pick<
  CodeProblemMark,
  "id" | "where" | "sentence" | "fixLabel"
>;

class ProblemGlyph extends GutterMarker {
  private readonly tone: CodeProblemMark["tone"];
  private readonly tips: readonly TipProblem[];
  private readonly onFix: (id: string) => void;
  private readonly fixClassName: string;
  constructor(
    tone: CodeProblemMark["tone"],
    tips: readonly TipProblem[],
    onFix: (id: string) => void,
    fixClassName: string,
  ) {
    super();
    this.tone = tone;
    this.tips = tips;
    this.onFix = onFix;
    this.fixClassName = fixClassName;
  }

  override eq(other: GutterMarker): boolean {
    return other instanceof ProblemGlyph && other.tone === this.tone &&
      JSON.stringify(other.tips) === JSON.stringify(this.tips);
  }

  override toDOM(): Node {
    const glyph = document.createElement("span");
    glyph.className =
      "ui-code-editor__glyph inline-grid size-4 place-items-center rounded-full text-[0.75rem] leading-4 text-background data-[tone=danger]:bg-destructive data-[tone=warning]:bg-amber-500";
    glyph.dataset.tone = this.tone;
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = this.tone === "danger" ? "✕" : "▲";
    const told = this.tips.filter((tip) => tip.sentence);
    if (told.length === 0) return glyph;
    const wrapper = document.createElement("span");
    wrapper.className = "ui-tooltip ui-code-editor__tip inline-grid";
    wrapper.dataset.state = "closed";
    wrapper.dataset.uiComponent = "tooltip";
    wrapper.dataset.variant = "description";
    const content = document.createElement("span");
    content.className =
      "ui-tooltip__content fixed z-50 hidden flex-col gap-2 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md [.ui-code-editor\\_\\_tip:is(:hover,:focus-within,[data-open=true]):not([data-dismissed=true])_&]:flex";
    content.id = `ui-code-tip-${++tipCount}`;
    content.setAttribute("role", "tooltip");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className =
      "ui-code-editor__tip-trigger inline-grid cursor-pointer appearance-none place-content-center place-items-center rounded-full border-0 bg-transparent p-0 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11";
    trigger.setAttribute(
      "aria-label",
      told.map((tip) => tip.sentence).join(" "),
    );
    trigger.append(glyph);
    for (const tip of told) {
      const block = document.createElement("span");
      block.className = "ui-code-editor__tip-problem flex flex-col gap-1";
      const where = document.createElement("span");
      where.className = "ui-code-editor__tip-where text-muted-foreground";
      where.textContent = tip.where ?? "";
      const sentence = document.createElement("span");
      sentence.textContent = tip.sentence ?? "";
      block.append(where, sentence);
      if (tip.fixLabel && tip.id !== undefined) {
        const id = tip.id;
        const fix = document.createElement("button");
        fix.type = "button";
        fix.className =
          `ui-code-editor__tip-fix self-start ${this.fixClassName}`;
        fix.textContent = tip.fixLabel;
        fix.addEventListener("click", () => this.onFix(id));
        block.append(fix);
      }
      content.append(block);
    }
    const place = () => {
      const box = trigger.getBoundingClientRect();
      content.style.insetBlockStart = `${box.bottom}px`;
      content.style.insetInlineStart = `${box.left}px`;
      content.style.maxInlineSize = `${
        Math.min(globalThis.innerWidth - box.left - 16, 320)
      }px`;
      delete wrapper.dataset.dismissed;
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (!wrapper.isConnected) {
        document.removeEventListener("keydown", dismissOnEscape);
        return;
      }
      if (event.key !== "Escape") return;
      wrapper.dataset.dismissed = "true";
      wrapper.dataset.open = "false";
    };
    const listenForEscape = () =>
      document.addEventListener("keydown", dismissOnEscape);
    const stopListeningWhenAway = () => {
      if (!wrapper.matches(":hover, :focus-within")) {
        document.removeEventListener("keydown", dismissOnEscape);
      }
    };
    wrapper.addEventListener("pointerenter", () => {
      place();
      listenForEscape();
    });
    wrapper.addEventListener("pointerleave", stopListeningWhenAway);
    trigger.addEventListener("focus", () => {
      place();
      listenForEscape();
    });
    trigger.addEventListener("click", () => {
      place();
      wrapper.dataset.open = wrapper.dataset.open === "true" ? "false" : "true";
    });
    wrapper.addEventListener("focusout", (event) => {
      if (!wrapper.contains(event.relatedTarget as Node | null)) {
        wrapper.dataset.open = "false";
        stopListeningWhenAway();
      }
    });
    wrapper.append(trigger, content);
    return wrapper;
  }
}

const exposeProblemGutter = ViewPlugin.define((view) => {
  const expose = () => {
    view.dom.querySelector(".cm-gutters")?.removeAttribute("aria-hidden");
    view.dom.querySelector(".cm-lineNumbers")?.setAttribute(
      "aria-hidden",
      "true",
    );
  };
  expose();
  return { update: expose };
});

function problemStart(
  doc: Text,
  problem: CodeProblemMark,
): number | null {
  if (problem.line < 1 || problem.line > doc.lines) return null;
  const line = doc.line(problem.line);
  return line.from +
    Math.min(Math.max((problem.column ?? 1) - 1, 0), line.length);
}

function announcementOf(problem: CodeProblemMark): string {
  return [problem.where, problem.sentence].filter(Boolean).join(". ");
}

function stepToProblem(
  problems: readonly CodeProblemMark[],
  direction: ProblemDirection,
) {
  return (view: EditorView): boolean => {
    const places = problems.flatMap((problem) => {
      const from = problemStart(view.state.doc, problem);
      return from === null ? [] : [{ from, problem }];
    }).sort((a, b) => a.from - b.from);
    const index = problemIndexFrom(
      places.map((place) => place.from),
      view.state.selection.main.head,
      direction,
    );
    if (index === null) return false;
    const { from, problem } = places[index];
    const told = announcementOf(problem);
    view.dispatch({
      selection: { anchor: from },
      scrollIntoView: true,
      effects: told === "" ? [] : [EditorView.announce.of(told)],
    });
    return true;
  };
}

export function codeProblemMarks(
  problems: readonly CodeProblemMark[],
  onFix: (id: string) => void,
  fixClassName: string,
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
    exposeProblemGutter,
    keymap.of([
      { key: "F8", run: stepToProblem(problems, 1) },
      { key: "Shift-F8", run: stepToProblem(problems, -1) },
    ]),
    gutter({
      class: "ui-code-editor__problem-gutter",
      initialSpacer: () => new ProblemGlyph("danger", [], onFix, fixClassName),
      lineMarker: (view, block) => {
        const line = view.state.doc.lineAt(block.from).number;
        const tone = toneOf(line);
        return tone === null ? null : new ProblemGlyph(
          tone,
          problems.filter((problem) => problem.line === line),
          onFix,
          fixClassName,
        );
      },
    }),
    EditorView.decorations.compute(["doc"], (state) =>
      Decoration.set(
        problems.flatMap((problem) => {
          if (problem.line < 1 || problem.line > state.doc.lines) return [];
          const line = state.doc.line(problem.line);
          const start = problemStart(state.doc, problem) ?? line.from;
          const end = problem.endColumn == null ? line.to : line.from +
            Math.min(Math.max(problem.endColumn - 1, 0), line.length);
          const from = end > start ? start : line.from;
          const to = end > start ? end : line.to;
          if (to <= from) return [];
          return [
            Decoration.mark({
              class:
                "ui-code-editor__problem underline decoration-wavy underline-offset-4 data-[tone=danger]:decoration-destructive data-[tone=warning]:decoration-dotted data-[tone=warning]:decoration-amber-500",
              attributes: { "data-tone": problem.tone },
            }).range(from, to),
          ];
        }),
        true,
      )),
  ];
}
