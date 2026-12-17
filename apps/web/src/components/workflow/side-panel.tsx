import { cn } from "cn";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type {
  HTMLAttributes,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
} from "react";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  initialPaneSize,
  paneAfterKey,
  paneLimits,
  type PaneName,
  type PaneSize,
  resizedPane,
} from "./pane-size.ts";

export type { PaneSize } from "./pane-size.ts";

export type SidePanelProps =
  & Omit<HTMLAttributes<HTMLElement>, "onChange">
  & {
    children: ReactNode;
    heading?: ReactNode;
    pane: Exclude<PaneName, "nav">;
    size?: PaneSize;
    onSizeChange: (size: PaneSize) => void;
    needsYou?: string;
    labels: {
      panel: string;
      resize: string;
      minimize: string;
      show: string;
    };
  };

function growthOf(element: Element): 1 | -1 {
  return getComputedStyle(element).direction === "rtl" ? 1 : -1;
}

const PANE_REM_SCALE = 0.875;

function paneUnitInPixels(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) *
    PANE_REM_SCALE;
}

function useMediaQuery(query: string): boolean {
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

export function SidePanel(
  {
    children,
    className,
    heading,
    labels,
    needsYou,
    onSizeChange,
    pane,
    size = initialPaneSize(pane),
    ...props
  }: SidePanelProps,
) {
  const beside = useMediaQuery(paneLimits[pane].besideFrom);
  const { width } = resizedPane(pane, size.width);
  const minimized = beside && size.minimized;
  const action = minimized ? labels.show : labels.minimize;
  const marked = minimized && needsYou !== undefined;
  const panel = useRef<HTMLElement>(null);
  const open = beside && !minimized;
  useLayoutEffect(() => {
    const element = panel.current;
    if (element === null) return;
    element.style.inlineSize = open ? `${width * PANE_REM_SCALE}rem` : "";
  }, [open, width]);
  const Chevron = minimized ? ChevronLeftIcon : ChevronRightIcon;

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const growth = growthOf(handle);
    const unit = paneUnitInPixels();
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
      growthOf(event.currentTarget),
    );
    if (!next) return;
    event.preventDefault();
    if (next.minimized) {
      event.currentTarget.parentElement
        ?.querySelector<HTMLElement>("[aria-expanded]")?.focus();
    }
    onSizeChange(next);
  };

  const toggle = beside && (
    <span className="ui-side-panel__toggle relative ms-auto inline-flex shrink-0 in-data-[hideable=false]:hidden">
      <Button
        aria-expanded={!minimized}
        aria-label={marked ? `${action}. ${needsYou}` : action}
        onClick={() => onSizeChange({ width, minimized: !minimized })}
        size="icon-sm"
        title={action}
        type="button"
        variant="ghost"
      >
        <Chevron aria-hidden="true" className="rtl:-scale-x-100" />
      </Button>
      {marked
        ? (
          <span className="ui-side-panel__mark pointer-events-none absolute end-0 top-0 size-2 rounded-full bg-orange-500" />
        )
        : null}
    </span>
  );

  return (
    <aside
      {...props}
      aria-label={labels.panel}
      className={cn(
        "ui-side-panel relative box-border flex min-h-0 max-w-full shrink-0 flex-col rounded-xl border border-sidebar-border bg-sidebar text-sidebar-foreground backdrop-blur",
        !beside && "w-full",
        className,
      )}
      data-state={!beside ? "stacked" : minimized ? "minimized" : "open"}
      data-ui-component="sidePanel"
      data-variant="default"
      ref={panel}
    >
      <div
        className={cn(
          "ui-side-panel__bar flex items-center gap-2 py-2",
          minimized ? "justify-end px-0" : "ps-2",
        )}
      >
        {minimized || !heading
          ? null
          : (
            <div className="ui-side-panel__heading min-w-0 px-2 text-base font-medium wrap-anywhere">
              {heading}
            </div>
          )}
        {toggle}
      </div>
      <div
        className="ui-side-panel__body min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4"
        hidden={minimized}
      >
        {children}
      </div>
      {beside && !minimized
        ? (
          <div
            aria-label={labels.resize}
            aria-orientation="vertical"
            aria-valuemax={paneLimits[pane].max}
            aria-valuemin={paneLimits[pane].min}
            aria-valuenow={width}
            className="ui-side-panel__handle absolute inset-y-2 start-0 flex w-2.5 cursor-col-resize touch-none justify-center after:w-0.5 after:rounded-full after:bg-transparent after:content-[''] hover:after:bg-border focus-visible:outline-none focus-visible:after:bg-ring"
            onKeyDown={press}
            onPointerDown={drag}
            role="separator"
            tabIndex={0}
          />
        )
        : null}
    </aside>
  );
}
