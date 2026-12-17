import type { KeyboardEvent, PointerEvent } from "react";
import { useRef, useState } from "react";
import { cn } from "cn";

const KEY_STEP = 16;

type Edge = "left" | "right";

function nextValue(
  key: string,
  value: number,
  min: number,
  max: number,
  edge: Edge,
): number | null {
  const grow = edge === "right" ? "ArrowRight" : "ArrowLeft";
  const shrink = edge === "right" ? "ArrowLeft" : "ArrowRight";
  if (key === grow) return Math.min(max, value + KEY_STEP);
  if (key === shrink) return Math.max(min, value - KEY_STEP);
  if (key === "Home") return min;
  if (key === "End") return max;
  return null;
}

function setResizing(active: boolean) {
  const root = document.documentElement;
  root.style.cursor = active ? "col-resize" : "";
  root.style.userSelect = active ? "none" : "";
  if (active) root.dataset.resizing = "true";
  else delete root.dataset.resizing;
}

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
    title,
    value,
    valueText,
  }: Readonly<{
    label: string;
    title: string;
    edge: Edge;
    value: number;
    min: number;
    max: number;
    valueText: string;
    chipText: string;
    collapsed?: boolean;
    collapseBelow?: number;
    railWidth?: number;
    onResize: (width: number, source: "drag" | "key") => void;
    onReset: () => void;
    onToggle?: () => void;
  }>,
) {
  const start = useRef<{ x: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = {
      x: event.clientX,
      value: collapsed && railWidth !== undefined ? railWidth : value,
    };
    setDragging(true);
    setResizing(true);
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
    setResizing(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (collapsed) {
      if (onToggle && (event.key === "Enter" || event.key === "End")) {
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
    const next = nextValue(event.key, value, min, max, edge);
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
      className={cn(
        "group/resize absolute inset-y-0 z-20 w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:left-[calc(50%-1px)] after:w-[3px] after:bg-transparent after:transition-colors hover:after:bg-primary focus-visible:after:bg-primary focus-visible:ring-2 focus-visible:ring-ring data-[state=dragging]:after:bg-primary motion-reduce:after:transition-none",
        edge === "left" ? "start-0" : "end-0",
      )}
      data-collapsed={collapsed ? "true" : undefined}
      data-edge={edge}
      data-slot="resize-handle"
      data-state={dragging ? "dragging" : "idle"}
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
      {dragging
        ? (
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-1/2 rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap text-muted-foreground shadow-md",
              edge === "left" ? "start-3" : "end-3",
              collapsed && "end-1 px-1 text-center whitespace-normal",
            )}
            data-slot="resize-handle-chip"
          >
            {chipText}
          </span>
        )
        : null}
    </div>
  );
}
