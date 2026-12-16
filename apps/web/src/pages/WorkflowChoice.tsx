import type { ReactNode } from "react";
import { FormField } from "@/components/form-field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export type WorkflowChoiceItem = Readonly<{
  id: string;
  title: string;
  description?: string;
}>;

export function WorkflowChoice(
  {
    id,
    label,
    labelHidden = false,
    items,
    value,
    onChange,
    placeholder,
    error,
    disabled = false,
  }: {
    id: string;
    label: string;
    labelHidden?: boolean;
    items: readonly WorkflowChoiceItem[];
    value: string;
    onChange: (id: string) => void;
    placeholder: string;
    error?: ReactNode;
    disabled?: boolean;
  },
) {
  const chosen = items.find((item) => item.id === value);
  const select = (
    <NativeSelect
      aria-describedby={error ? `${id}-error` : undefined}
      aria-invalid={error ? true : undefined}
      aria-label={labelHidden ? label : undefined}
      className="w-full"
      disabled={disabled}
      id={id}
      onChange={(event) => onChange(event.target.value)}
      required={!labelHidden}
      value={chosen === undefined ? "" : chosen.id}
    >
      {chosen === undefined
        ? (
          <NativeSelectOption disabled value="">
            {placeholder}
          </NativeSelectOption>
        )
        : null}
      {items.map((item) => (
        <NativeSelectOption key={item.id} value={item.id}>
          {item.title}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
  return (
    <>
      {labelHidden
        ? (
          <>
            {select}
            {error
              ? (
                <p
                  className="text-xs text-destructive"
                  id={`${id}-error`}
                  role="alert"
                >
                  {error}
                </p>
              )
              : null}
          </>
        )
        : (
          <FormField
            error={error}
            htmlFor={id}
            label={label}
            required
          >
            {select}
          </FormField>
        )}
      {chosen?.description
        ? <p className="text-xs text-muted-foreground">{chosen.description}</p>
        : null}
    </>
  );
}
