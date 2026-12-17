import { useId } from "react";
import { ListFilterIcon, SearchIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export function SearchField(
  { label, placeholder, value, onValueChange, shortcut, className }: {
    readonly label: string;
    readonly placeholder: string;
    readonly value: string;
    readonly onValueChange: (value: string) => void;
    readonly shortcut?: string;
    readonly className?: string;
  },
) {
  const id = useId();
  return (
    <div
      className={cn("relative flex items-center", className)}
      data-slot="search-field"
    >
      <label className="sr-only" htmlFor={id}>{label}</label>
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute left-3.5 size-4 text-subtle"
      />
      <Input
        className="h-(--shadcn-control-h) rounded-md bg-card pr-12 pl-10 text-sm"
        id={id}
        onChange={(event) => onValueChange(event.target.value)}
        placeholder={placeholder}
        type="search"
        value={value}
      />
      {shortcut
        ? (
          <kbd className="pointer-events-none absolute right-3 font-sans text-sm text-subtle max-md:hidden">
            {shortcut}
          </kbd>
        )
        : null}
    </div>
  );
}

export function FilterButton(
  { children, onClick, expanded }: {
    readonly children: string;
    readonly onClick: () => void;
    readonly expanded?: boolean;
  },
) {
  return (
    <Button
      aria-expanded={expanded}
      className="h-(--shadcn-control-h) gap-2.5 px-4 text-sm"
      data-slot="filter-button"
      onClick={onClick}
      variant="outline"
    >
      <ListFilterIcon aria-hidden />
      {children}
    </Button>
  );
}

export function Segmented<Value extends string>(
  { label, options, value, onValueChange }: {
    readonly label: string;
    readonly options: readonly {
      readonly value: Value;
      readonly label: string;
    }[];
    readonly value: Value;
    readonly onValueChange: (value: Value) => void;
  },
) {
  return (
    <ToggleGroup
      aria-label={label}
      className="h-(--shadcn-control-h) rounded-md border bg-card p-0.5"
      data-slot="segmented"
      onValueChange={(next) => {
        const choice = options.find((option) => option.value === next);
        if (choice) onValueChange(choice.value);
      }}
      type="single"
      value={value}
    >
      {options.map((option) => (
        <ToggleGroupItem
          className="h-full rounded-sm px-3.5 text-sm font-medium text-subtle data-[state=on]:bg-raised data-[state=on]:text-foreground data-[state=on]:ring-1 data-[state=on]:ring-border"
          key={option.value}
          value={option.value}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
