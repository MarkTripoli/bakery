import { useEffect, useRef } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  placeholder as placeholderExtension,
} from "@codemirror/view";

export type EditorViewOptions = {
  readonly ariaLabel: string;
  readonly initialText: string;
  readonly readOnly: boolean;
  readonly wrap?: boolean;
  readonly placeholder?: string;
  readonly extensions?: readonly Extension[];
  readonly markedLines?: readonly number[];
  readonly onViewChange?: (view: EditorView | null) => void;
};

export function useEditorView(options: EditorViewOptions) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const access = useRef(new Compartment());
  const marks = useRef(new Compartment());
  const wrapping = useRef(new Compartment());
  const wrap = options.wrap ?? true;
  const marked = (options.markedLines ?? []).join(",");
  const mount = useRef(options);
  mount.current = options;

  useEffect(() => {
    const {
      ariaLabel,
      extensions,
      initialText,
      onViewChange,
      placeholder,
      readOnly,
    } = mount.current;
    const created = new EditorView({
      parent: host.current ?? undefined,
      state: EditorState.create({
        doc: initialText,
        extensions: [
          wrapping.current.of(
            mount.current.wrap === false ? [] : EditorView.lineWrapping,
          ),
          EditorView.contentAttributes.of({
            "aria-label": ariaLabel,
            "aria-multiline": "true",
          }),
          access.current.of(accessExtension(readOnly)),
          marks.current.of([]),
          placeholder ? placeholderExtension(placeholder) : [],
          ...(extensions ?? []),
        ],
      }),
    });
    view.current = created;
    onViewChange?.(created);
    return () => {
      onViewChange?.(null);
      created.destroy();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    view.current?.dispatch({
      effects: access.current.reconfigure(accessExtension(options.readOnly)),
    });
  }, [options.readOnly]);

  useEffect(() => {
    view.current?.dispatch({
      effects: wrapping.current.reconfigure(
        wrap ? EditorView.lineWrapping : [],
      ),
    });
  }, [wrap]);

  useEffect(() => {
    view.current?.dispatch({
      effects: marks.current.reconfigure(
        markedExtension(marked === "" ? [] : marked.split(",").map(Number)),
      ),
    });
  }, [marked]);

  return { host, view };
}

function accessExtension(readOnly: boolean): Extension {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.contentAttributes.of(
      readOnly ? { "aria-readonly": "true" } : {},
    ),
  ];
}

function markedExtension(lines: readonly number[]): Extension {
  return EditorView.decorations.compute(["doc"], (state) =>
    Decoration.set(
      [...new Set(lines)]
        .filter((line) => line >= 1 && line <= state.doc.lines)
        .sort((a, b) => a - b)
        .map((line) =>
          Decoration.line({
            class: "ui-document-editor__marked bg-amber-500/15",
          })
            .range(state.doc.line(line).from)
        ),
    ));
}
