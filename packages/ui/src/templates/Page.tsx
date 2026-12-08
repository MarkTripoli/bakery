import { type ReactNode, useSyncExternalStore } from "react";
import type { PaneSize } from "../foundations/pane-size.ts";
import { SidePanel, type SidePanelProps } from "../molecules/SidePanel.tsx";
import "../page.css";

export type PageRail = {
  children: ReactNode;
  labels: SidePanelProps["labels"];
  size?: PaneSize;
  onSizeChange: (size: PaneSize) => void;
  needsYou?: string;
};

export type PageProps = {
  children: ReactNode;
  rail?: PageRail;
};

const SIDE_BY_SIDE = "(min-width: 1500px)";

function subscribe(changed: () => void): () => void {
  const query = globalThis.matchMedia(SIDE_BY_SIDE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

export function useRailBeside(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => globalThis.matchMedia(SIDE_BY_SIDE).matches,
    () => false,
  );
}

export function Page({ children, rail }: PageProps) {
  const sideBySide = useRailBeside();
  const variant = rail ? (sideBySide ? "beside" : "stacked") : "single";
  return (
    <div
      className="ui-page"
      data-state="default"
      data-ui-component="page"
      data-variant={variant}
    >
      <div className="ui-page__main">{children}</div>
      {rail && sideBySide
        ? (
          <div className="ui-page__rail">
            <SidePanel
              labels={rail.labels}
              needsYou={rail.needsYou}
              onSizeChange={rail.onSizeChange}
              pane="rail"
              side="end"
              size={rail.size}
            >
              <div className="ui-page__cards">{rail.children}</div>
            </SidePanel>
          </div>
        )
        : rail
        ? (
          <aside aria-label={rail.labels.panel} className="ui-page__stack">
            {rail.children}
          </aside>
        )
        : null}
    </div>
  );
}
