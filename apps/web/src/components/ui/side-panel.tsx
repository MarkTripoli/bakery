import type {
  HTMLAttributes,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
} from "react";
import { useSyncExternalStore } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const paneLimits = {
  rail: {
    initial: 29.9375,
    min: 22,
    max: 38,
    besideFrom: "(min-width: 1500px)",
  },
  panels: {
    initial: 23,
    min: 18,
    max: 32,
    besideFrom: "(min-width: 1280px)",
  },
} as const;

export type PaneName = keyof typeof paneLimits;
export type PaneSize = { width: number; minimized: boolean };

function initialPaneSize(pane: PaneName): PaneSize {
  return { width: paneLimits[pane].initial, minimized: false };
}

function resizedPane(pane: PaneName, width: number): PaneSize {
  const { min, max } = paneLimits[pane];
  const quarter = Math.round(width * 4) / 4;
  return { width: Math.min(max, Math.max(min, quarter)), minimized: false };
}

function paneAfterKey(
  pane: PaneName,
  size: PaneSize,
  key: string,
  growth: 1 | -1,
): PaneSize | undefined {
  if (key === "Enter") return { ...size, minimized: !size.minimized };
  const width = {
    ArrowLeft: size.width - growth,
    ArrowRight: size.width + growth,
    Home: paneLimits[pane].min,
    End: paneLimits[pane].max,
  }[key];
  return width === undefined ? undefined : resizedPane(pane, width);
}

export type SidePanelProps =
  & Omit<HTMLAttributes<HTMLElement>, "className" | "style" | "onChange">
  & {
    children: ReactNode;
    heading?: ReactNode;
    pane: PaneName;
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

function remInPixels(element: Element): number {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const scale = parseFloat(
    getComputedStyle(element).getPropertyValue("--ui-scale"),
  );
  return root * (scale || 1);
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
  const Chevron = minimized ? ChevronLeftIcon : ChevronRightIcon;

  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const handle = event.currentTarget;
    const growth = growthOf(handle);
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
      growthOf(event.currentTarget),
    );
    if (!next) return;
    event.preventDefault();
    if (next.minimized) {
      event.currentTarget.parentElement!
        .querySelector<HTMLElement>("[aria-expanded]")?.focus();
    }
    onSizeChange(next);
  };

  const toggle = beside && (
    <span
      className="relative ms-auto inline-flex shrink-0 group-data-[hideable=false]/side-panel:hidden"
      data-slot="side-panel-toggle"
    >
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
          <span
            className="pointer-events-none absolute end-0 top-0 size-2 rounded-full bg-warning"
            data-slot="side-panel-mark"
          />
        )
        : null}
    </span>
  );

  return (
    <aside
      {...props}
      aria-label={labels.panel}
      className={cn(
        "group/side-panel sticky top-[calc(var(--crumb-h)+0.625rem)] flex max-h-[calc(100dvh-var(--crumb-h)-3rem)] min-h-0 max-w-full shrink-0 flex-col self-start rounded-lg border border-sidebar-border bg-sidebar text-sidebar-foreground backdrop-blur-sm",
        !beside && "w-full",
      )}
      data-slot="side-panel"
      data-state={!beside ? "stacked" : minimized ? "minimized" : "open"}
      style={beside && !minimized
        ? { inlineSize: `calc(var(--ui-scale, 1) * ${width}rem)` }
        : undefined}
    >
      <div
        className={cn(
          "flex items-center gap-2 py-2 ps-2",
          minimized && "justify-end ps-0",
        )}
        data-slot="side-panel-bar"
      >
        {minimized || !heading ? null : (
          <div
            className="min-w-0 px-2 text-base font-medium wrap-anywhere"
            data-slot="side-panel-heading"
          >
            {heading}
          </div>
        )}
        {toggle}
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-4"
        data-slot="side-panel-body"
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
            className="absolute inset-y-2 start-0 flex w-2.5 cursor-col-resize touch-none justify-center outline-none after:w-0.5 after:rounded-full after:content-[''] hover:after:bg-primary focus-visible:after:bg-primary active:after:bg-primary"
            data-slot="side-panel-handle"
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
