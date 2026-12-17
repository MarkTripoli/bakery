import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  type NavItem,
  navItemSelected,
  type NavVariant,
  type ShellNavigate,
} from "./nav-items.ts";

const ROW =
  "flex min-h-[2.3125rem] items-center gap-3 rounded-md px-2.5 text-base/6 font-medium text-sidebar-foreground no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 [&_svg]:size-[1.125rem] [&_svg]:shrink-0";

function Badge(
  { item, compact }: { readonly item: NavItem; readonly compact: boolean },
) {
  const marker = item.badge ? "count" : item.badgeLabel ? "unknown" : null;
  if (marker === null) return null;
  const dot = cn(
    "size-1.5 shrink-0 rounded-full",
    marker === "count"
      ? "bg-warning"
      : "border border-muted-foreground bg-transparent",
  );
  return (
    <span
      data-slot="nav-badge"
      data-marker={marker}
      className={compact
        ? "absolute top-1 right-1 inline-flex"
        : "ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground"}
    >
      <span aria-hidden="true" className={dot} />
      {item.badge && !compact
        ? (
          <span aria-hidden={item.badgeLabel ? true : undefined}>
            {item.badge}
          </span>
        )
        : null}
      {item.badgeLabel
        ? <span className="sr-only">{item.badgeLabel}</span>
        : null}
    </span>
  );
}

function Row(
  { item, current, onNavigate, variant }: {
    readonly item: NavItem;
    readonly current: boolean;
    readonly onNavigate?: ShellNavigate;
    readonly variant: NavVariant;
  },
) {
  const compact = variant === "compact";
  const tooltip = compact && typeof item.label === "string"
    ? item.label
    : undefined;
  const label = (
    <span
      data-slot="nav-label"
      className={compact
        ? "sr-only"
        : "min-w-0 flex-1 break-words hyphens-auto"}
    >
      {item.label}
    </span>
  );
  if (item.disabled) {
    return (
      <span
        aria-disabled="true"
        title={tooltip}
        className={cn(ROW, "cursor-default text-muted-foreground")}
      >
        {item.icon}
        {label}
        {item.disabledHint && !compact
          ? (
            <span className="ml-auto text-xs text-muted-foreground">
              {item.disabledHint}
            </span>
          )
          : null}
      </span>
    );
  }
  return (
    <a
      aria-current={current ? "page" : undefined}
      data-slot="nav-link"
      href={item.href}
      onClick={(event) => onNavigate?.(event, item)}
      title={tooltip}
      className={cn(
        ROW,
        compact && "relative justify-center px-0",
        variant === "drawer" && "min-h-11",
        current
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "hover:bg-foreground/5 [&_svg]:text-muted-foreground",
      )}
    >
      {item.icon}
      {label}
      <Badge compact={compact} item={item} />
    </a>
  );
}

export function NavRail(
  { currentPath, items, label, onNavigate, selectedId, variant }: {
    readonly items: readonly NavItem[];
    readonly currentPath: string;
    readonly selectedId?: string;
    readonly label: string;
    readonly onNavigate?: ShellNavigate;
    readonly variant: NavVariant;
  },
) {
  const row = (item: NavItem) => (
    <li key={item.id}>
      <Row
        current={navItemSelected(item, currentPath, selectedId)}
        item={item}
        onNavigate={onNavigate}
        variant={variant}
      />
    </li>
  );
  const rows: ReactNode[] = [];
  for (let index = 0; index < items.length;) {
    const group = items[index].group;
    if (group === undefined) {
      rows.push(row(items[index]));
      index += 1;
      continue;
    }
    const run: NavItem[] = [];
    while (index < items.length && items[index].group === group) {
      run.push(items[index]);
      index += 1;
    }
    rows.push(
      <li
        data-slot="nav-group"
        key={`group-${group}`}
        className="grid gap-1 py-3"
      >
        {variant === "compact"
          ? <span aria-hidden="true" className="mx-2.5 block border-t" />
          : (
            <span
              aria-hidden="true"
              data-slot="nav-group-heading"
              className="px-2.5 text-xs text-muted-foreground hyphens-auto"
            >
              {group}
            </span>
          )}
        <ul
          aria-label={group}
          role="group"
          className="m-0 grid list-none grid-cols-1 gap-[0.21875rem] p-0"
        >
          {run.map(row)}
        </ul>
      </li>,
    );
  }
  return (
    <nav aria-label={label} data-slot="nav-rail" data-variant={variant}>
      <ul className="m-0 grid list-none grid-cols-1 gap-[0.21875rem] p-0">
        {rows}
      </ul>
    </nav>
  );
}
