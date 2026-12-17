import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function SearchField(
  { clearLabel, value, onValueChange, ...props }: Readonly<{
    clearLabel: string;
    value: string;
    onValueChange: (value: string) => void;
    name: string;
    placeholder?: string;
    "aria-label": string;
  }>,
) {
  return (
    <div className="relative min-w-0 flex-1 sm:max-w-xs">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        {...props}
        className="pr-9 pl-8 pointer-coarse:h-11"
        onChange={(event) => onValueChange(event.currentTarget.value)}
        type="search"
        value={value}
      />
      {value.length > 0
        ? (
          <Button
            aria-label={clearLabel}
            className="absolute top-1/2 right-1 -translate-y-1/2"
            onClick={() => onValueChange("")}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <XIcon aria-hidden="true" />
          </Button>
        )
        : null}
    </div>
  );
}
