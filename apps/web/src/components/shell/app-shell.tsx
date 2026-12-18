import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useToastStackSize } from "./use-toast-stack-size.ts";

export const APP_SHELL_MAIN_ID = "bakery-main";

function setShellWidth(node: HTMLElement, name: string, value: string | null) {
  if (value === null) node.style.removeProperty(name);
  else node.style.setProperty(name, value);
}

export type AppShellVariant = "sheet" | "pane" | "rail";
export type InspectorSize = "standard" | "medium" | "wide";
export type MainInset = "padded" | "flush" | "page" | "pageWide";

const INSPECTOR_WIDTH: Record<InspectorSize, string> = {
  standard: "w-80",
  medium: "w-[24.5rem]",
  wide: "w-[31rem]",
};

export type AppShellProps = Readonly<{
  skipLinkLabel: string;
  sidebar: ReactNode;
  topBar: ReactNode;
  children: ReactNode;
  inspector?: ReactNode;
  inspectorSize?: InspectorSize;
  inspectorWidth?: number;
  inspectorResize?: ReactNode;
  inspectorToggle?: ReactNode;
  inspectorMinimized?: boolean;
  inspectorLabel?: string;
  sidebarWidth?: number;
  sidebarResize?: ReactNode;
  mainInset?: MainInset;
  sectionNavigation?: ReactNode;
  statusStrip?: ReactNode;
  bottomNavigation?: ReactNode;
  navigationLabel: string;
  navigationOpen?: boolean;
  onNavigationOpenChange?: (open: boolean) => void;
  navigationDismissLabel?: string;
  state?: "default" | "loading" | "error";
  variant?: AppShellVariant;
  appearance?: "organization";
}>;

function SkipLink({ label }: { readonly label: string }) {
  return (
    <a
      data-slot="app-shell-skip-link"
      href={`#${APP_SHELL_MAIN_ID}`}
      className="sr-only z-50 rounded-md bg-background text-sm font-medium text-foreground focus-visible:not-sr-only focus-visible:absolute focus-visible:inline-flex focus-visible:min-h-10 focus-visible:items-center focus-visible:px-3 focus-visible:top-2 focus-visible:left-2 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {label}
    </a>
  );
}

export function AppShell(
  {
    appearance,
    bottomNavigation,
    children,
    inspector,
    inspectorMinimized = false,
    inspectorLabel,
    inspectorResize,
    inspectorSize = "standard",
    inspectorToggle,
    inspectorWidth,
    mainInset = "padded",
    navigationDismissLabel,
    navigationLabel,
    navigationOpen = false,
    onNavigationOpenChange,
    sectionNavigation,
    sidebar,
    sidebarResize,
    sidebarWidth,
    skipLinkLabel,
    state = "default",
    statusStrip,
    topBar,
    variant = "rail",
  }: AppShellProps,
) {
  const sheet = variant === "sheet";
  const rail = variant === "rail";
  const sized = inspectorWidth !== undefined && !inspectorMinimized;
  const windowed = !sheet && !(variant === "pane" && inspector);
  const root = useRef<HTMLDivElement>(null);
  const [toastRegion, setToastRegion] = useState<HTMLElement | null>(null);
  useToastStackSize(toastRegion);
  const menuWidth = sidebarWidth === undefined ? null : `${sidebarWidth}px`;
  const toolsWidth = sized ? `${inspectorWidth}px` : null;
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    setShellWidth(node, "--shell-menu-w", menuWidth);
    setShellWidth(node, "--shell-tools-w", toolsWidth);
  }, [menuWidth, toolsWidth]);
  return (
    <div
      aria-busy={state === "loading" || undefined}
      data-slot="app-shell"
      data-appearance={appearance}
      data-inspector={inspector ? inspectorSize : undefined}
      data-main-inset={mainInset}
      data-state={state}
      data-variant={variant}
      ref={root}
      className={cn(
        "relative isolate flex min-h-dvh min-w-0 flex-wrap items-stretch bg-background bg-ambient font-sans text-foreground",
        windowed &&
          "has-[[data-slot=task-page]]:h-dvh has-[[data-slot=task-page]]:flex-nowrap",
      )}
    >
      {sheet
        ? (
          <Sheet open={navigationOpen} onOpenChange={onNavigationOpenChange}>
            <SheetContent
              data-slot="app-shell-drawer"
              side="left"
              showCloseButton={false}
              aria-label={navigationDismissLabel}
              className="data-[side=left]:w-[min(18rem,86vw)] gap-0 overflow-y-auto border-sidebar-border bg-sidebar p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] frost reduced-transparency:bg-background"
            >
              <SheetTitle className="sr-only">{navigationLabel}</SheetTitle>
              <SheetDescription className="sr-only">
                {navigationLabel}
              </SheetDescription>
              {sidebar}
            </SheetContent>
          </Sheet>
        )
        : (
          <aside
            aria-label={navigationLabel}
            data-slot="app-shell-sidebar"
            className="sticky top-0 z-20 h-dvh max-w-full min-w-0 shrink-0 self-start border-e border-sidebar-border bg-sidebar frost reduced-transparency:bg-background"
          >
            <SkipLink label={skipLinkLabel} />
            {sidebar}
            {sidebarResize}
          </aside>
        )}
      <div
        data-slot="app-shell-column"
        className={cn(
          "flex min-w-0 flex-1 basis-96 flex-col",
          windowed &&
            "has-[[data-slot=task-page]]:min-h-0 has-[[data-slot=task-page]]:overflow-hidden",
        )}
      >
        <header
          data-slot="app-shell-header"
          className={cn(
            "sticky top-0 z-30 flex min-h-14 shrink-0 items-center border-b border-line bg-background/70 frost reduced-transparency:bg-background has-[>[data-slot=app-shell-skip-link]:only-child]:hidden empty:hidden",
            sheet ? "px-4" : "px-6",
          )}
        >
          {sheet ? <SkipLink label={skipLinkLabel} /> : null}
          {topBar}
        </header>
        <div
          data-slot="app-shell-body"
          className={cn(
            "flex min-w-0 flex-1 max-[1279px]:block",
            windowed && "has-[[data-slot=task-page]]:min-h-0",
          )}
        >
          {sectionNavigation}
          <main
            id={APP_SHELL_MAIN_ID}
            tabIndex={-1}
            className={cn(
              "box-border min-w-0 flex-1 outline-none [&_h1[tabindex='-1']]:outline-none [&>[data-update-cover]:not([hidden])]:contents",
              mainInset === "padded" &&
                (sheet
                  ? "px-[max(1rem,env(safe-area-inset-left))] py-4"
                  : "p-6"),
              sheet && bottomNavigation &&
                "pb-[calc(4.75rem+env(safe-area-inset-bottom))]",
              windowed &&
                "has-[[data-slot=task-page]]:min-h-0 has-[[data-slot=task-page]]:h-full",
            )}
          >
            {children}
          </main>
        </div>
        {statusStrip
          ? (
            <div data-slot="app-shell-status" className="min-w-0">
              {statusStrip}
            </div>
          )
          : null}
        <div
          className="pointer-events-none sticky bottom-[calc(var(--space-6)+env(safe-area-inset-bottom))] z-(--layer-tooltip) flex h-0 flex-col items-center justify-end gap-2 px-4 max-[743px]:bottom-[calc(var(--space-16)+var(--space-3)+env(safe-area-inset-bottom))] max-[743px]:[body:has([data-slot=inbox-frame][data-state=selecting])_&]:bottom-[calc(var(--space-16)+var(--space-12)+var(--space-3)+env(safe-area-inset-bottom))]"
          data-slot="toast-region"
          ref={setToastRegion}
        />
      </div>
      {inspector
        ? (
          <aside
            aria-label={inspectorLabel}
            data-slot="app-shell-inspector"
            data-minimized={inspectorMinimized ? "" : undefined}
            className={cn(
              "relative min-w-0 border-line bg-card frost-card reduced-transparency:bg-solid",
              rail
                ? "sticky top-0 grid h-dvh shrink-0 self-start overflow-y-auto border-s"
                : "basis-full border-t",
              rail && (inspectorMinimized
                ? "w-9 content-start justify-items-center pt-2"
                : sized
                ? "w-(--shell-tools-w)"
                : INSPECTOR_WIDTH[inspectorSize]),
            )}
          >
            {inspectorMinimized ? null : inspectorResize}
            {inspectorToggle}
            <div className={inspectorMinimized ? "hidden" : "contents"}>
              {inspector}
            </div>
          </aside>
        )
        : null}
      {sheet && bottomNavigation
        ? (
          <div
            data-slot="app-shell-bottom"
            className="fixed inset-x-0 bottom-0 z-30 min-w-0"
          >
            {bottomNavigation}
          </div>
        )
        : null}
    </div>
  );
}
