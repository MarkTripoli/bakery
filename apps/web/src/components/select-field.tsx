import type { ChangeEvent, ReactNode } from "react";
import { useId } from "react";
import { fieldDescription } from "@/components/form-field";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

export type SelectOption = Readonly<{ value: string; label: string }>;

export function SelectField(
  {
    label,
    labelHidden = false,
    options,
    value,
    onChange,
    error,
    hint,
    disabled,
    id,
    className,
    "data-testid": testId,
  }: Readonly<{
    label: ReactNode;
    labelHidden?: boolean;
    options: readonly SelectOption[];
    value: string;
    onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
    error?: ReactNode;
    hint?: ReactNode;
    disabled?: boolean;
    id?: string;
    className?: string;
    "data-testid"?: string;
  }>,
) {
  const generated = useId();
  const htmlFor = id ?? generated;
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2", className)}
      data-slot="select-field"
      data-state={error ? "invalid" : "default"}
    >
      <Label htmlFor={htmlFor} className={labelHidden ? "sr-only" : undefined}>
        {label}
      </Label>
      <NativeSelect
        aria-describedby={fieldDescription(htmlFor, error, hint)}
        aria-invalid={error ? true : undefined}
        data-testid={testId}
        disabled={disabled}
        id={htmlFor}
        onChange={onChange}
        value={value}
      >
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {error
        ? (
          <p
            id={`${htmlFor}-error`}
            role="alert"
            className="text-xs text-destructive"
          >
            {error}
          </p>
        )
        : hint
        ? (
          <p id={`${htmlFor}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )
        : null}
    </div>
  );
}
