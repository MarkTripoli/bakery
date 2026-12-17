import { type ReactNode, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type MenuPickerItem = {
  disabled?: boolean;
  href?: string;
  id: string;
  label: ReactNode;
  selected?: boolean;
  tone?: "danger";
};

const ITEM_CLASS =
  "flex w-full items-center rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted aria-pressed:font-medium aria-pressed:text-foreground disabled:pointer-events-none disabled:opacity-50";

export function MenuPicker(
  { align = "end", children, items, label, onSelect, title, word }: {
    readonly align?: "start" | "end";
    readonly children?: ReactNode;
    readonly items: MenuPickerItem[];
    readonly label: string;
    readonly onSelect: (id: string) => void;
    readonly title?: string;
    readonly word: string;
  },
) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={label}
          size="sm"
          title={title}
          type="button"
          variant="ghost"
        >
          {children ?? (
            <>
              {label}
              <ChevronDownIcon aria-hidden="true" />
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        aria-label={word}
        className="w-56 p-1"
        role="dialog"
      >
        <nav aria-label={word}>
          <ul className="m-0 flex list-none flex-col p-0">
            {items.map((item) => (
              <li key={item.id}>
                {item.href
                  ? (
                    <a
                      aria-current={item.selected ? "page" : undefined}
                      aria-disabled={item.disabled || undefined}
                      className={ITEM_CLASS}
                      href={item.disabled ? undefined : item.href}
                    >
                      {item.label}
                    </a>
                  )
                  : (
                    <Button
                      aria-pressed={item.selected}
                      className={cn(
                        ITEM_CLASS,
                        "h-auto justify-start font-normal",
                        item.tone === "danger" ? "text-destructive" : null,
                      )}
                      data-tone={item.tone}
                      disabled={item.disabled}
                      onClick={() => {
                        setOpen(false);
                        onSelect(item.id);
                      }}
                      type="button"
                      variant="ghost"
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
