import { type ComponentProps, type ReactNode, useId } from "react";
import { RadioGroupItem } from "@/components/ui/radio-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export function RadioChoice(
  { label, description, className, id, ...props }:
    & ComponentProps<typeof RadioGroupItem>
    & Readonly<{ label: ReactNode; description?: ReactNode }>,
) {
  const generatedId = useId();
  const itemId = id ?? generatedId;
  return (
    <label
      className={cn(
        "relative flex min-h-11 cursor-pointer items-start gap-3 rounded-md border bg-card px-3 py-2.5 text-sm has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 has-disabled:cursor-not-allowed has-disabled:opacity-60 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        className,
      )}
      data-slot="radio-choice"
      htmlFor={itemId}
    >
      <RadioGroupItem
        {...props}
        className="peer absolute inset-0 size-full cursor-pointer rounded-md border-0 opacity-0 shadow-none disabled:cursor-not-allowed"
        id={itemId}
      />
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-full border border-input bg-background after:size-2 after:rounded-full after:bg-primary after:opacity-0 peer-data-[state=checked]:border-primary peer-data-[state=checked]:after:opacity-100"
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
  { label, value, options, onValueChange }: Readonly<{
    label: string;
    value: string;
    options: readonly Readonly<{ value: string; label: string }>[];
    onValueChange: (value: string) => void;
  }>,
) {
  return (
    <ToggleGroup
      aria-label={label}
      className="flex-wrap"
      data-slot="segmented-choice"
      onValueChange={(next) => {
        if (next) onValueChange(next);
      }}
      type="single"
      value={value}
      variant="outline"
    >
      {options.map((option) => (
        <ToggleGroupItem
          className="pointer-coarse:h-11"
          key={option.value}
          value={option.value}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
