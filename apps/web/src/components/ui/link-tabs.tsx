import { Link, type LinkProps } from "@tanstack/react-router";
import { cn } from "cn";

export type LinkTab = Readonly<{
  id: string;
  to: LinkProps["to"];
  label: string;
}>;

export function LinkTabs(
  { "aria-label": label, selected, tabs }: {
    readonly "aria-label": string;
    readonly selected: string;
    readonly tabs: readonly LinkTab[];
  },
) {
  return (
    <nav
      aria-label={label}
      data-slot="link-tabs"
      className="flex h-9 w-fit items-center gap-1 pointer-coarse:h-11"
    >
      {tabs.map((tab) => {
        const current = tab.id === selected;
        return (
          <Link
            key={tab.id}
            to={tab.to}
            aria-current={current ? "page" : undefined}
            data-slot="link-tab"
            className={cn(
              "relative inline-flex h-full items-center rounded-md px-2 text-sm font-medium whitespace-nowrap text-foreground/60 transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:text-muted-foreground dark:hover:text-foreground",
              "after:absolute after:inset-x-0 after:bottom-[-5px] after:h-0.5 after:bg-foreground after:opacity-0 after:transition-opacity",
              current &&
                "text-foreground after:opacity-100 dark:text-foreground",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
