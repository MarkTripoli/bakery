import { type ReactNode, useState } from "react";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { LogoMark } from "@/components/brand/logo-mark";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export type WorkspaceOption = {
  readonly id: string;
  readonly name: string;
  readonly note?: ReactNode;
  readonly selected?: boolean;
};

export function WorkspaceSwitcher(
  {
    compact,
    label,
    more,
    onOpenChange,
    onSelect,
    options,
    product,
    workspace,
  }: {
    readonly label: string;
    readonly workspace: ReactNode;
    readonly product?: string;
    readonly options: readonly WorkspaceOption[];
    readonly more?: { readonly id: string; readonly label: string };
    readonly onSelect: (id: string) => void;
    readonly onOpenChange?: (open: boolean) => void;
    readonly compact: boolean;
  },
) {
  const [open, setOpen] = useState(false);
  const visibleName = typeof workspace === "string"
    ? [workspace, product].filter(Boolean).join(" ")
    : undefined;
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
      }}
    >
      <DropdownMenuTrigger
        aria-label={visibleName ? `${visibleName}, ${label}` : label}
        data-slot="workspace-switcher"
        title={typeof workspace === "string" ? workspace : undefined}
        className={cn(
          "box-border flex min-h-10 w-full min-w-0 cursor-pointer flex-nowrap items-center gap-2.5 rounded-lg border-0 bg-transparent px-2 text-left text-sidebar-foreground outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring",
          compact && "justify-center px-0",
        )}
      >
        <span aria-hidden="true" className="flex shrink-0">
          <LogoMark />
        </span>
        <span
          className={compact ? "sr-only" : "flex min-w-0 flex-1 flex-col"}
        >
          <span
            className="truncate text-[0.9375rem]/5 font-semibold"
            data-slot="workspace-switcher-name"
          >
            {workspace}
          </span>
          {product
            ? (
              <span className="truncate text-xs text-muted-foreground">
                {product}
              </span>
            )
            : null}
        </span>
        {compact ? null : (
          <ChevronsUpDownIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={label}
        align="start"
        className={compact ? "w-64" : undefined}
      >
        <DropdownMenuLabel
          aria-hidden="true"
          className="text-xs font-normal text-muted-foreground"
        >
          {label}
        </DropdownMenuLabel>
        {options.map((option) => (
          <DropdownMenuItem
            aria-current={option.selected ? "true" : undefined}
            key={option.id}
            onSelect={() => onSelect(option.id)}
            className="gap-3"
          >
            <span
              aria-hidden="true"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-foreground/[0.04] text-xs font-semibold"
            >
              {[...option.name][0]?.toUpperCase()}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{option.name}</span>
              {option.note
                ? (
                  <span className="text-xs text-muted-foreground">
                    {option.note}
                  </span>
                )
                : null}
            </span>
            {option.selected ? <CheckIcon aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
        {more
          ? (
            <DropdownMenuItem onSelect={() => onSelect(more.id)}>
              {more.label}
            </DropdownMenuItem>
          )
          : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
