import { useRef } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useI18n } from "../i18n/I18nProvider.tsx";

export function SearchField(
  { className, id, label, maxLength, onChange, placeholder, value }: {
    readonly className?: string;
    readonly id?: string;
    readonly label: string;
    readonly maxLength?: number;
    readonly onChange: (value: string) => void;
    readonly placeholder?: string;
    readonly value: string;
  },
) {
  const { translate } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={cn("relative flex min-w-0 items-center", className)}
      data-slot="search-field"
    >
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
      />
      <Input
        aria-label={label}
        className="pr-9 pl-8 pointer-coarse:h-11"
        id={id}
        maxLength={maxLength}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={placeholder ?? label}
        ref={input}
        type="search"
        value={value}
      />
      {value.length > 0
        ? (
          <Button
            aria-label={translate("core.actions.clearSearch")}
            className="absolute right-0.5 pointer-coarse:size-11"
            onClick={() => {
              onChange("");
              input.current?.focus();
            }}
            size="icon-sm"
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
