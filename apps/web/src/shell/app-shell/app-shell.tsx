import { type CSSProperties, type ReactNode, useState } from "react";
import { Sheet } from "./sheet.tsx";
import { ToastRegionContext } from "./toast-region.ts";
import { useToastStackSize } from "./use-toast-stack-size.ts";

export type AppShellProps = {
  skipLinkLabel: string;
  sidebar: ReactNode;
  topBar: ReactNode;
  children: ReactNode;
  inspector?: ReactNode;
  inspectorSize?: "standard" | "medium" | "wide";
  inspectorWidth?: number;
  inspectorResize?: ReactNode;
  sidebarWidth?: number;
  sidebarResize?: ReactNode;
  mainInset?: "padded" | "flush" | "page" | "pageWide";
  sectionNavigation?: ReactNode;
  statusStrip?: ReactNode;
  bottomNavigation?: ReactNode;
  navigationLabel: string;
  navigationOpen?: boolean;
  onNavigationOpenChange?: (open: boolean) => void;
  navigationDismissLabel?: string;
  state?: "default" | "loading" | "error";
  variant?: "sheet" | "pane" | "rail";
  appearance?: "installation" | "organization";
};

export const APP_SHELL_MAIN_ID = "bakery-main";

export function AppShell(
  {
    bottomNavigation,
    children,
    inspector,
    inspectorSize = "standard",
    inspectorResize,
    inspectorWidth,
    sidebarResize,
    sidebarWidth,
    mainInset = "padded",
    navigationDismissLabel,
    navigationLabel,
    navigationOpen = false,
    onNavigationOpenChange,
    sectionNavigation,
    sidebar,
    skipLinkLabel,
    state = "default",
    statusStrip,
    topBar,
    variant = "rail",
    appearance,
  }: AppShellProps,
) {
  const [toastRegion, setToastRegion] = useState<HTMLElement | null>(null);
  useToastStackSize(toastRegion);
  const skipLink = (
    <a className="bakery-app-shell__skip-link" href={`#${APP_SHELL_MAIN_ID}`}>
      {skipLinkLabel}
    </a>
  );
  return (
    <div
      aria-busy={state === "loading" || undefined}
      className={`bakery-app-shell bakery-app-shell--${variant}`}
      data-inspector={inspector ? "true" : undefined}
      data-inspector-size={inspector ? inspectorSize : undefined}
      data-inspector-width={inspector && inspectorWidth !== undefined
        ? "set"
        : undefined}
      data-sidebar-width={sidebarWidth === undefined ? undefined : "set"}
      style={{
        ...(inspector && inspectorWidth !== undefined
          ? { "--layout-inspector": `${inspectorWidth}px` }
          : {}),
        ...(sidebarWidth === undefined
          ? {}
          : { "--layout-sidebar": `${sidebarWidth}px` }),
      } as CSSProperties}
      data-main-inset={mainInset}
      data-appearance={appearance}
      data-state={state}
      data-variant={variant}
      data-ui-component="appShell"
    >
      <div className="bakery-app-shell__frame">
        {variant === "sheet"
          ? (
            <div className="bakery-app-shell__drawer">
              <Sheet
                dismissLabel={navigationDismissLabel}
                onClick={(event) => {
                  if (event.target !== event.currentTarget) return;
                  const panel = event.currentTarget.getBoundingClientRect();
                  if (
                    event.clientX < panel.left || event.clientX > panel.right
                  ) onNavigationOpenChange?.(false);
                }}
                onOpenChange={onNavigationOpenChange}
                open={navigationOpen}
                title={navigationLabel}
                variant="side"
              >
                {sidebar}
              </Sheet>
            </div>
          )
          : (
            <aside
              aria-label={navigationLabel}
              className="bakery-app-shell__sidebar"
            >
              {skipLink}
              {sidebar}
              {sidebarResize}
            </aside>
          )}
        <div className="bakery-app-shell__column">
          <ToastRegionContext.Provider value={toastRegion}>
            <header className="bakery-app-shell__header">
              {variant === "sheet" ? skipLink : null}
              {topBar}
            </header>
            <div className="bakery-app-shell__body">
              {sectionNavigation}
              <main
                className="bakery-app-shell__main"
                id={APP_SHELL_MAIN_ID}
                tabIndex={-1}
              >
                {children}
              </main>
            </div>
            {statusStrip
              ? <div className="bakery-app-shell__status">{statusStrip}</div>
              : null}
            <div
              className="ui-toast-region"
              data-ui-component="toastRegion"
              ref={setToastRegion}
            />
          </ToastRegionContext.Provider>
        </div>
        {inspector
          ? (
            <div className="bakery-app-shell__inspector">
              {inspectorResize}
              {inspector}
            </div>
          )
          : null}
        {variant === "sheet" && bottomNavigation
          ? <div className="bakery-app-shell__bottom">{bottomNavigation}</div>
          : null}
      </div>
    </div>
  );
}
