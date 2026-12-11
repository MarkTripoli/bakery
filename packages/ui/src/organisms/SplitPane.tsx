import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ResizeHandle } from "../atoms/ResizeHandle.tsx";
import {
  listWidth,
  SPLIT_BREAKPOINT,
  SPLIT_LIST_MIN,
  SPLIT_VIEWER_MIN,
  useSplitShare,
} from "../atoms/split-width.ts";
import "../split-pane.css";

export type SplitPaneProps = Readonly<{
  list: ReactNode;
  viewer: ReactNode | null;
  onWideChange?: (wide: boolean) => void;
  handleLabel: string;
  handleTitle: string;
  valueText: (width: number) => string;
  chipText: (width: number) => string;
}>;

export function SplitPane(
  {
    chipText,
    handleLabel,
    handleTitle,
    list,
    onWideChange,
    valueText,
    viewer,
  }: SplitPaneProps,
) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const split = useSplitShare();
  useLayoutEffect(() => {
    const element = frame.current;
    if (element === null) return;
    const measure = () => setWidth(element.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const wide = width >= SPLIT_BREAKPOINT;
  useLayoutEffect(() => {
    onWideChange?.(wide);
  }, [wide, onWideChange]);
  const splitting = wide && viewer !== null;
  const listPixels = listWidth(split.share, width);
  const viewerPixels = width - listPixels;
  return (
    <div
      className="ui-split-pane"
      data-state={splitting ? "split" : "single"}
      data-ui-component="splitPane"
      data-variant="default"
      ref={frame}
      style={splitting
        ? { gridTemplateColumns: `${listPixels}px minmax(0, 1fr)` }
        : undefined}
    >
      <div className="ui-split-pane__list">{list}</div>
      {splitting
        ? (
          <div className="ui-split-pane__viewer">
            <ResizeHandle
              label={handleLabel}
              title={handleTitle}
              edge="left"
              min={SPLIT_VIEWER_MIN}
              max={Math.max(SPLIT_VIEWER_MIN, width - SPLIT_LIST_MIN)}
              value={viewerPixels}
              valueText={valueText(viewerPixels)}
              chipText={chipText(viewerPixels)}
              onResize={(next) => split.resize(width - next, width)}
              onReset={split.reset}
            />
            <div className="ui-split-pane__viewer-body">{viewer}</div>
          </div>
        )
        : null}
    </div>
  );
}
