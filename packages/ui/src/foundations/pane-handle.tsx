import type { KeyboardEvent, PointerEvent } from "react";
import { useSyncExternalStore } from "react";
import {
  paneAfterKey,
  paneLimits,
  type PaneName,
  type PaneSize,
  resizedPane,
} from "./pane-size.ts";

function growthOf(element: Element, side: "start" | "end"): 1 | -1 {
  const mirrored = getComputedStyle(element).direction === "rtl";
  return (side === "start") !== mirrored ? 1 : -1;
}

function remInPixels(element: Element): number {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const scale = parseFloat(
    getComputedStyle(element).getPropertyValue("--ui-scale"),
  );
  return root * (scale || 1);
}

export function useBesideContent(pane: PaneName): boolean {
  const query = paneLimits[pane].besideFrom;
  return useSyncExternalStore(
    (changed) => {
      const list = globalThis.matchMedia(query);
      list.addEventListener("change", changed);
      return () => list.removeEventListener("change", changed);
    },
    () => globalThis.matchMedia(query).matches,
    () => true,
  );
}

export function paneInlineSize(pane: PaneName, size: PaneSize): string {
  return `calc(var(--ui-scale) * ${resizedPane(pane, size.width).width}rem)`;
}

export function PaneHandle(
  { label, onSizeChange, pane, side, size }: {
    label: string;
    onSizeChange: (size: PaneSize) => void;
    pane: PaneName;
    side: "start" | "end";
    size: PaneSize;
  },
) {
  const { width } = resizedPane(pane, size.width);

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const growth = growthOf(handle, side);
    const unit = remInPixels(handle);
    const from = event.clientX;
    const start = width;
    handle.setPointerCapture(event.pointerId);
    const move = (next: globalThis.PointerEvent) =>
      onSizeChange(
        resizedPane(pane, start + (growth * (next.clientX - from)) / unit),
      );
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  };

  const press = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = paneAfterKey(
      pane,
      { width, minimized: size.minimized },
      event.key,
      growthOf(event.currentTarget, side),
    );
    if (!next) return;
    event.preventDefault();
    if (next.minimized) {
      event.currentTarget.parentElement!
        .querySelector<HTMLElement>("[data-pane-toggle]")?.focus();
    }
    onSizeChange(next);
  };

  return (
    <div
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemax={paneLimits[pane].max}
      aria-valuemin={paneLimits[pane].min}
      aria-valuenow={width}
      className="ui-side-panel__handle"
      data-side={side}
      onKeyDown={press}
      onPointerDown={drag}
      role="separator"
      tabIndex={0}
    />
  );
}
