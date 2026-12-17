import { type ReactNode, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export type ChoiceItem = Readonly<{
  id: string;
  label: ReactNode;
  selected: boolean;
}>;

export function ChoicePopover(
  { label, triggerLabel, items, onSelect }: Readonly<{
    label: string;
    triggerLabel: string;
    items: readonly ChoiceItem[];
    onSelect: (id: string) => void;
  }>,
) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          className="pointer-coarse:h-11"
          type="button"
          variant="outline"
        >
          {triggerLabel}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={label} className="w-56 p-1">
        <nav aria-label={label}>
          <ul className="m-0 flex list-none flex-col p-0">
            {items.map((item) => (
              <li key={item.id}>
                <Button
                  aria-pressed={item.selected}
                  className="h-auto w-full justify-start px-2 py-1.5 text-left font-normal aria-pressed:font-medium aria-pressed:text-foreground pointer-coarse:h-11"
                  onClick={() => {
                    onSelect(item.id);
                    setOpen(false);
                  }}
                  type="button"
                  variant="ghost"
                >
                  {item.label}
                </Button>
              </li>
            ))}
          </ul>
        </nav>
      </PopoverContent>
    </Popover>
  );
}
