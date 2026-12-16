import type { ChangeEvent } from "react";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export function RunSelect(
  { label, options, value, onChange }: Readonly<{
    label: string;
    value: string;
    options: readonly Readonly<{ label: string; value: string }>[];
    onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  }>,
) {
  return (
    <Label
      data-slot="run-select"
      className="w-full flex-col items-start gap-1.5 text-xs text-muted-foreground"
    >
      {label}
      <NativeSelect
        size="sm"
        className="w-full text-foreground"
        value={value}
        onChange={onChange}
      >
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Label>
  );
}
