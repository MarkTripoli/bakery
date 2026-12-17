import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  SquarePenIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { NavVariant, ShellNavigate } from "./nav-items.ts";

export type RecentStatus = "waiting" | "running" | "queued" | "done" | "failed";

export type RecentItem = {
  readonly id: string;
  readonly label: ReactNode;
  readonly href: string;
  readonly status?: RecentStatus;
  readonly statusLabel?: string;
  readonly current?: boolean;
};

export type RecentList = {
  readonly label: string;
  readonly items: readonly RecentItem[];
  readonly all?: { readonly label: string; readonly href: string };
};

const RECENT_ICONS = {
  waiting: CircleIcon,
  running: CircleDotIcon,
  queued: CircleDashedIcon,
  done: CircleCheckIcon,
  failed: CircleAlertIcon,
} as const;

const RECENT_TONES = {
  waiting: "text-warning",
  running: "text-sidebar-foreground",
  queued: "text-muted-foreground",
  done: "text-success",
  failed: "text-destructive",
} as const;

const RECENT_ROW =
  "flex min-h-8 items-center gap-3 rounded-md px-2.5 text-sm text-sidebar-foreground no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11";

function Recent(
  { drawer, onNavigate, recent }: {
    readonly drawer: boolean;
    readonly onNavigate?: ShellNavigate;
    readonly recent: RecentList;
  },
) {
  return (
    <nav aria-label={recent.label} data-slot="sidebar-recent" className="grid">
      <p
        aria-hidden="true"
        className="m-0 px-2.5 pt-5 pb-1.5 text-sm text-muted-foreground hyphens-auto"
      >
        {recent.label}
      </p>
      <ul className="m-0 grid list-none grid-cols-1 gap-[0.21875rem] p-0">
        {recent.items.map((item) => {
          const status = item.status ?? "queued";
          const Icon = RECENT_ICONS[status];
          return (
            <li key={item.id}>
              <a
                aria-current={item.current ? "page" : undefined}
                href={item.href}
                onClick={(event) => onNavigate?.(event, item)}
                title={typeof item.label === "string" ? item.label : undefined}
                className={cn(
                  RECENT_ROW,
                  drawer && "min-h-11",
                  item.current
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "hover:bg-foreground/5",
                )}
              >
                <span
                  data-status={status}
                  className={cn("inline-flex shrink-0", RECENT_TONES[status])}
                >
                  <Icon aria-hidden="true" className="size-3.5" />
                </span>
                <span className="min-w-0 truncate">{item.label}</span>
                {item.statusLabel
                  ? <span className="sr-only">{item.statusLabel}</span>
                  : null}
              </a>
            </li>
          );
        })}
        {recent.all
          ? (
            <li>
              <a
                href={recent.all.href}
                onClick={(event) => onNavigate?.(event, recent.all!)}
                className={cn(
                  RECENT_ROW,
                  "pl-[2.375rem] text-muted-foreground hover:bg-foreground/5",
                )}
              >
                {recent.all.label}
              </a>
            </li>
          )
          : null}
      </ul>
    </nav>
  );
}

export type NewTaskAction = {
  readonly label: string;
  readonly hint?: string;
  readonly selected?: boolean;
  readonly onSelect: () => void;
};

export function SidebarNav(
  {
    collapse,
    footer,
    navigation,
    newTask,
    note,
    onNavigate,
    recent,
    secondaryNavigation,
    variant,
    workspace,
  }: {
    readonly workspace?: ReactNode;
    readonly collapse?: ReactNode;
    readonly newTask?: NewTaskAction;
    readonly navigation: ReactNode;
    readonly recent?: RecentList;
    readonly secondaryNavigation?: ReactNode;
    readonly footer?: ReactNode;
    readonly note?: ReactNode;
    readonly onNavigate?: ShellNavigate;
    readonly variant: NavVariant;
  },
) {
  const compact = variant === "compact";
  const drawer = variant === "drawer";
  const showRecent = !compact && recent !== undefined &&
    recent.items.length > 0;
  return (
    <div
      data-slot="shell-sidebar"
      data-variant={variant}
      className={cn(
        "box-border flex min-h-full max-w-full min-w-0 flex-col font-sans wrap-anywhere text-sidebar-foreground",
        drawer ? "w-auto p-0" : "backdrop-blur-xl backdrop-saturate-150",
        variant === "labelled" &&
          "w-[calc(var(--layout-sidebar)+2.5rem)] px-2.5 pt-2.5 pb-2",
        compact &&
          "w-[var(--layout-sidebar-collapsed)] min-w-[var(--layout-sidebar-collapsed)] items-stretch px-1.5 pt-2.5 pb-2",
      )}
    >
      {workspace || collapse
        ? (
          <div
            className={cn(
              "flex items-center justify-between gap-1.5",
              compact && "flex-col",
            )}
          >
            {workspace
              ? (
                <div
                  data-slot="sidebar-workspace"
                  className={cn("min-w-0", compact ? "w-full" : "flex-1")}
                >
                  {workspace}
                </div>
              )
              : null}
            {collapse}
          </div>
        )
        : null}
      {newTask
        ? (
          <Button
            variant="ghost"
            aria-current={newTask.selected ? "page" : undefined}
            aria-label={compact ? newTask.label : undefined}
            data-slot="sidebar-new-task"
            onClick={newTask.onSelect}
            title={compact ? newTask.label : undefined}
            type="button"
            className={cn(
              "mt-3 box-border flex h-auto min-h-[max(2.25rem,2.3125rem)] justify-start whitespace-normal active:not-aria-[haspopup]:translate-y-0 w-full shrink-0 cursor-pointer items-center gap-3 rounded-lg border border-border bg-foreground/[0.04] px-2.5 text-left text-base/6 font-medium text-sidebar-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-sidebar-accent pointer-coarse:min-h-11",
              compact && "justify-center px-0",
            )}
          >
            <SquarePenIcon
              aria-hidden="true"
              className="size-[1.125rem] shrink-0"
            />
            <span className={compact ? "sr-only" : "min-w-0 flex-1 truncate"}>
              {newTask.label}
            </span>
            {newTask.hint && variant === "labelled"
              ? (
                <kbd className="shrink-0 rounded-sm border border-border px-1.5 font-sans text-xs text-muted-foreground">
                  {newTask.hint}
                </kbd>
              )
              : null}
          </Button>
        )
        : null}
      <div
        data-slot="sidebar-scroll"
        className={cn(
          "mt-3 flex min-h-0 flex-1 flex-col",
          !drawer && "overflow-y-auto",
        )}
      >
        {navigation}
        {showRecent
          ? <Recent drawer={drawer} onNavigate={onNavigate} recent={recent} />
          : null}
      </div>
      {secondaryNavigation || footer
        ? (
          <div className="mt-2 grid shrink-0 grid-cols-1 gap-1 border-t border-sidebar-border pt-2">
            {secondaryNavigation}
            {footer
              ? (
                <div
                  data-slot="sidebar-footer"
                  className={cn(
                    "flex min-w-0 gap-1",
                    compact
                      ? "flex-col items-center"
                      : "flex-nowrap items-center",
                  )}
                >
                  {footer}
                </div>
              )
              : null}
          </div>
        )
        : null}
      {note && !compact
        ? (
          <p className="m-0 px-2 py-1 text-[0.6875rem]/5 text-muted-foreground">
            {note}
          </p>
        )
        : null}
    </div>
  );
}
