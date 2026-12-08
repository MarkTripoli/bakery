import type {
  HTMLAttributes,
  KeyboardEvent,
  PointerEvent,
  ReactNode,
} from "react";
import { useSyncExternalStore } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { IconButton } from "../atoms/IconButton.tsx";
import {
  initialPaneSize,
  paneAfterKey,
  paneLimits,
  type PaneName,
  type PaneSize,
  resizedPane,
} from "../foundations/pane-size.ts";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../glass.css";

export type SidePanelProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLElement>, "onChange">>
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
  const chevron = minimized ? "chevron-left" : "chevron-right";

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
    <span className="ui-side-panel__toggle">
      <IconButton
        aria-expanded={!minimized}
        label={marked ? `${action}. ${needsYou}` : action}
        onClick={() => onSizeChange({ width, minimized: !minimized })}
        title={action}
        variant="compact"
      >
        <IconGlyph name={chevron} />
      </IconButton>
      {marked ? <span className="ui-side-panel__mark" /> : null}
    </span>
  );

  return (
    <aside
      {...props}
      aria-label={labels.panel}
      className="ui-side-panel"
      data-state={!beside ? "stacked" : minimized ? "minimized" : "open"}
      data-ui-component="sidePanel"
      data-variant="default"
      style={beside && !minimized
        ? { inlineSize: `calc(var(--ui-scale) * ${width}rem)` }
        : undefined}
    >
      <div className="ui-side-panel__bar">
        {minimized || !heading
          ? null
          : <div className="ui-side-panel__heading">{heading}</div>}
        {toggle}
      </div>
      <div className="ui-side-panel__body" hidden={minimized}>{children}</div>
      {beside && !minimized
        ? (
          <div
            aria-label={labels.resize}
            aria-orientation="vertical"
            aria-valuemax={paneLimits[pane].max}
            aria-valuemin={paneLimits[pane].min}
            aria-valuenow={width}
            className="ui-side-panel__handle"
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
