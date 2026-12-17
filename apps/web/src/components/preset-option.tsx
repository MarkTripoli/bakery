import { type ReactNode, useId } from "react";
import { RadioGroupItem } from "@/components/ui/radio-group";

export function PresetOption(
  { description, disabled, title, value }: {
    readonly description?: ReactNode;
    readonly disabled: boolean;
    readonly title: ReactNode;
    readonly value: string;
  },
) {
  const id = useId();
  return (
    <label
      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 has-disabled:cursor-not-allowed has-disabled:opacity-50"
      data-slot="preset-option"
    >
      <RadioGroupItem
        aria-describedby={description ? `${id}-description` : undefined}
        aria-labelledby={`${id}-title`}
        className="mt-0.5"
        disabled={disabled}
        value={value}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium" id={`${id}-title`}>
          {title}
        </span>
        {description
          ? (
            <span
              className="text-sm text-muted-foreground"
              id={`${id}-description`}
            >
              {description}
            </span>
          )
          : null}
      </span>
    </label>
  );
}
