import type { KeyboardEvent, PointerEvent } from "react";
import { useRef, useState } from "react";
import {
  nextResizeValue,
  railKeyAction,
  type ResizeEdge,
} from "./resize-math.ts";
import "./resize-handle.css";

export type ResizeHandleProps = Readonly<{
  label: string;
  title: string;
  edge: ResizeEdge;
  value: number;
  min: number;
  max: number;
  valueText: string;
  chipText: string;
  collapsed?: boolean;
  collapseBelow?: number;
  railWidth?: number;
  state?: "idle" | "dragging";
  onResize: (width: number, source: "drag" | "key") => void;
  onReset: () => void;
  onToggle?: () => void;
}>;

export function ResizeHandle(
  {
    chipText,
    collapseBelow,
    collapsed = false,
    edge,
    label,
    max,
    min,
    onReset,
    onResize,
    onToggle,
    railWidth,
    state,
    title,
    value,
    valueText,
  }: ResizeHandleProps,
) {
  const start = useRef<{ x: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const shownState = state ?? (dragging ? "dragging" : "idle");
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = {
      x: event.clientX,
      value: collapsed && railWidth !== undefined ? railWidth : value,
    };
    setDragging(true);
    document.documentElement.dataset.resizing = "true";
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (from === null) return;
    const moved = event.clientX - from.x;
    const wanted = from.value + (edge === "right" ? moved : -moved);
    if (onToggle && collapseBelow !== undefined) {
      if (!collapsed && wanted < min - collapseBelow) {
        onToggle();
        return;
      }
      if (collapsed && wanted < min) return;
      if (collapsed) onToggle();
    }
    onResize(Math.round(Math.min(max, Math.max(min, wanted))), "drag");
  };
  const stop = () => {
    start.current = null;
    setDragging(false);
    delete document.documentElement.dataset.resizing;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (collapsed) {
      if (onToggle && railKeyAction(event.key) === "expand") {
        event.preventDefault();
        onToggle();
      }
      return;
    }
    if (onToggle && event.key === "Enter") {
      event.preventDefault();
      onToggle();
      return;
    }
    const next = nextResizeValue(event.key, value, min, max, edge);
    if (next === null) return;
    event.preventDefault();
    onResize(next, "key");
  };
  return (
    <div
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={max}
      aria-valuemin={min}
      aria-valuenow={value}
      aria-valuetext={valueText}
      className={`ui-resize-handle ui-resize-handle--${edge}`}
      data-state={shownState}
      data-collapsed={collapsed ? "true" : undefined}
      data-ui-component="resizeHandle"
      data-variant="default"
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      onLostPointerCapture={stop}
      onPointerCancel={stop}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      role="separator"
      tabIndex={0}
      title={title}
    >
      {shownState === "dragging"
        ? (
          <span className="ui-resize-handle__chip" aria-hidden="true">
            {chipText}
          </span>
        )
        : null}
    </div>
  );
}
