import type { ComponentProps, ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function RadioChoice(
  { label, description, className, ...props }:
    & Omit<ComponentProps<"input">, "type">
    & Readonly<{ label: ReactNode; description?: ReactNode }>,
) {
  return (
    <label
      className={cn(
        "relative flex min-h-11 cursor-pointer items-start gap-3 rounded-md border bg-card px-3 py-2.5 text-sm has-checked:border-primary has-checked:bg-primary/5 has-disabled:cursor-not-allowed has-disabled:opacity-60 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        className,
      )}
      data-slot="radio-choice"
    >
      <Input
        {...props}
        className="peer absolute inset-0 m-0 h-auto border-0 p-0 shadow-none size-full cursor-pointer appearance-none rounded-md opacity-0 disabled:cursor-not-allowed"
        type="radio"
      />
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border border-input bg-background after:size-2 after:rounded-full after:bg-primary after:opacity-0 peer-checked:border-primary peer-checked:after:opacity-100"
        data-slot="radio-glyph"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium text-foreground">{label}</span>
        {description
          ? <span className="text-muted-foreground">{description}</span>
          : null}
      </span>
    </label>
  );
}

export function SegmentedChoice(
  { label, name, value, options, onValueChange }: Readonly<{
    label: string;
    name: string;
    value: string;
    options: readonly Readonly<{ value: string; label: string }>[];
    onValueChange: (value: string) => void;
  }>,
) {
  return (
    <fieldset
      aria-label={label}
      className="m-0 inline-flex min-w-0 flex-wrap rounded-md border bg-muted p-0.5"
      data-slot="segmented-choice"
    >
      {options.map((option) => (
        <label
          className="relative cursor-pointer rounded-sm px-3 py-1.5 text-sm text-muted-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-xs has-focus-visible:ring-3 has-focus-visible:ring-ring/50 pointer-coarse:py-3"
          key={option.value}
        >
          <Input
            checked={option.value === value}
            className="sr-only"
            name={name}
            onChange={(event) => onValueChange(event.target.value)}
            type="radio"
            value={option.value}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
