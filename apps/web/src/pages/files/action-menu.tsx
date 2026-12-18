import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type ActionMenuItem = Readonly<{
  id: string;
  label: ReactNode;
  disabled?: boolean;
  href?: string;
  selected?: boolean;
  tone?: "danger";
}>;

const ITEM =
  "h-auto min-h-8 w-full justify-start px-2 py-1.5 text-left font-normal whitespace-normal pointer-coarse:min-h-11";

export function ActionMenu(
  {
    label,
    items,
    onSelect,
    open,
    onOpenChange,
    trigger,
    triggerLabel,
    triggerTitle,
    selection = false,
    align = "start",
    triggerClassName,
    message,
  }: Readonly<{
    label: string;
    items: readonly ActionMenuItem[];
    onSelect: (id: string) => void;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    trigger: ReactNode;
    triggerLabel: string;
    triggerTitle?: string;
    selection?: boolean;
    align?: "start" | "end";
    triggerClassName?: string;
    message?: ReactNode;
  }>,
) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={triggerLabel}
          title={triggerTitle}
          className={cn(
            "pointer-coarse:h-11 pointer-coarse:min-w-11",
            triggerClassName,
          )}
        >
          {trigger}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        aria-label={label}
        className="w-auto min-w-48 max-w-80 p-1"
      >
        {message ?? null}
        {message ? null : (
          <nav aria-label={label}>
            <ul className="m-0 flex list-none flex-col p-0">
              {items.map((item) => (
                <li key={item.id}>
                  {item.href
                    ? (
                      <Button
                        asChild
                        variant="ghost"
                        size="sm"
                        className={ITEM}
                      >
                        <a
                          aria-current={item.selected ? "page" : undefined}
                          aria-disabled={item.disabled || undefined}
                          href={item.disabled ? undefined : item.href}
                        >
                          {item.label}
                        </a>
                      </Button>
                    )
                    : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-pressed={selection
                          ? item.selected === true
                          : undefined}
                        data-tone={item.tone}
                        disabled={item.disabled}
                        onClick={() => onSelect(item.id)}
                        className={cn(
                          ITEM,
                          item.tone === "danger"
                            ? "text-destructive hover:text-destructive"
                            : null,
                          selection && item.selected ? "font-medium" : null,
                        )}
                      >
                        {item.label}
                      </Button>
                    )}
                </li>
              ))}
            </ul>
          </nav>
        )}
      </PopoverContent>
    </Popover>
  );
}
