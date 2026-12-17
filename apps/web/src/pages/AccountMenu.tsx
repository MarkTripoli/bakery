import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const ITEM =
  "flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 pointer-coarse:min-h-11";

export function AccountMenu(
  { compact = false, label, trigger, items, onSelect, triggerTestId }: {
    readonly compact?: boolean;
    readonly triggerTestId?: string;
    readonly label: string;
    readonly trigger: ReactNode;
    readonly items: {
      id: string;
      label: string;
      disabled: boolean;
      href?: string;
      tone?: "danger";
      testId?: string;
      ariaLabel?: string;
      describedBy?: string;
      title?: string;
    }[];
    readonly onSelect: (id: string) => void;
  },
) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          className="pointer-coarse:h-11"
          data-testid={triggerTestId}
          size="sm"
          type="button"
          variant="ghost"
        >
          {trigger}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={compact ? "end" : "start"}
        aria-label={label}
        className={cn("gap-0 p-1", compact ? "w-auto" : "w-56")}
        role="dialog"
      >
        <nav aria-label={label}>
          <ul className="flex flex-col">
            {items.map((item) => (
              <li key={item.id}>
                {item.href
                  ? (
                    <a
                      aria-disabled={item.disabled || undefined}
                      className={ITEM}
                      href={item.disabled ? undefined : item.href}
                    >
                      {item.label}
                    </a>
                  )
                  : (
                    <Button
                      variant="ghost"
                      className={cn(
                        ITEM,
                        "h-auto justify-start font-normal",
                        item.tone === "danger" ? "text-destructive" : null,
                      )}
                      aria-describedby={item.describedBy}
                      aria-label={item.ariaLabel}
                      data-testid={item.testId}
                      data-tone={item.tone}
                      disabled={item.disabled}
                      title={item.title}
                      onClick={() => {
                        setOpen(false);
                        onSelect(item.id);
                      }}
                      type="button"
                    >
                      {item.label}
                    </Button>
                  )}
              </li>
            ))}
          </ul>
        </nav>
      </PopoverContent>
    </Popover>
  );
}
