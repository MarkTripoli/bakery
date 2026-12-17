import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export function initialsOf(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((part) =>
    [...part][0]?.toUpperCase() ?? ""
  ).join("");
}

export function UserMenu(
  { compact, heading, items, name, onSelect }: {
    readonly name: string;
    readonly heading?: ReactNode;
    readonly items: readonly { readonly id: string; readonly label: string }[];
    readonly onSelect: (id: string) => void;
    readonly compact: boolean;
  },
) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={name}
        data-slot="user-menu"
        className={cn(
          "box-border flex min-h-10 min-w-0 flex-1 cursor-pointer flex-nowrap items-center gap-3 rounded-lg border-0 bg-transparent px-2 text-left text-sidebar-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring",
          compact && "w-full flex-none justify-center px-0",
        )}
      >
        <span
          aria-hidden="true"
          className="inline-flex size-[1.625rem] shrink-0 items-center justify-center rounded-full bg-foreground/[0.04] text-[0.6875rem] font-semibold"
        >
          {initialsOf(name)}
        </span>
        <span
          data-slot="user-menu-name"
          title={name}
          className={compact
            ? "sr-only"
            : "min-w-0 flex-1 truncate text-[0.9375rem]/[1.375rem] font-medium"}
        >
          {name}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={name}
        align="start"
        side="top"
        className={compact ? "w-56" : undefined}
      >
        {heading
          ? (
            <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">
              {heading}
            </DropdownMenuLabel>
          )
          : null}
        {items.map((item) => (
          <DropdownMenuItem
            key={item.id}
            onSelect={() => onSelect(item.id)}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
