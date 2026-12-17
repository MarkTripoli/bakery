import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  type NavItem,
  navItemSelected,
  type ShellNavigate,
} from "./nav-items.ts";

const TAB =
  "flex min-h-[3.125rem] min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 rounded-sm border-0 bg-transparent p-0 font-sans text-muted-foreground no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[1.125rem] [&_svg]:shrink-0";

function TabLabel({ children }: { readonly children: ReactNode }) {
  return (
    <span className="max-w-full truncate text-[0.6875rem]/5">{children}</span>
  );
}

export function BottomNav(
  { currentPath, items, label, more, note, onNavigate, selectedId }: {
    readonly items: readonly NavItem[];
    readonly currentPath: string;
    readonly selectedId?: string;
    readonly label: string;
    readonly onNavigate?: ShellNavigate;
    readonly more: {
      readonly label: ReactNode;
      readonly icon: ReactNode;
      readonly expanded: boolean;
      readonly onSelect: () => void;
    };
    readonly note?: ReactNode;
  },
) {
  return (
    <nav
      aria-label={label}
      data-slot="bottom-nav"
      data-ui-component="bottomNav"
      className="box-border min-w-0 border-t border-sidebar-border bg-background/80 px-[max(0.75rem,env(safe-area-inset-left))] pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] frost reduced-transparency:bg-background"
    >
      <ul className="m-0 flex list-none gap-1 p-0">
        {items.map((item) => (
          <li className="flex min-w-0 flex-1" key={item.id}>
            {item.disabled
              ? (
                <span
                  aria-disabled="true"
                  className={cn(TAB, "cursor-default opacity-60")}
                >
                  {item.icon}
                  <TabLabel>{item.label}</TabLabel>
                  {item.disabledHint
                    ? <span className="sr-only">{item.disabledHint}</span>
                    : null}
                </span>
              )
              : (
                <a
                  aria-current={navItemSelected(item, currentPath, selectedId)
                    ? "page"
                    : undefined}
                  href={item.href}
                  onClick={(event) => onNavigate?.(event, item)}
                  className={cn(TAB, "aria-[current=page]:text-foreground")}
                >
                  {item.icon}
                  <TabLabel>{item.label}</TabLabel>
                </a>
              )}
          </li>
        ))}
        <li className="flex min-w-0 flex-1">
          <Button
            variant="ghost"
            aria-expanded={more.expanded}
            aria-haspopup="dialog"
            className={cn(
              TAB,
              "h-auto rounded-none border-0 font-normal whitespace-normal active:not-aria-[haspopup]:translate-y-0",
            )}
            onClick={more.onSelect}
            type="button"
          >
            {more.icon}
            <TabLabel>{more.label}</TabLabel>
          </Button>
        </li>
      </ul>
      {note
        ? (
          <p className="m-0 text-center text-[0.6875rem]/4 text-muted-foreground">
            {note}
          </p>
        )
        : null}
    </nav>
  );
}
