import { type ReactNode, type SelectHTMLAttributes, useId } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "cn";

type OwnerAttribute = "data-state" | "data-ui-component" | "data-variant";

export type ComboboxOption = {
  disabled?: boolean;
  label: string;
  value: string;
};

export type ComboboxProps =
  & Omit<
    & Omit<
      SelectHTMLAttributes<HTMLSelectElement>,
      "className" | "style" | OwnerAttribute
    >
    & Partial<Record<OwnerAttribute, never>>,
    "children" | "multiple"
  >
  & {
    appearance?: "field" | "filter";
    width?: "default" | "short";
    label: string;
    labelHidden?: boolean;
    leading?: ReactNode;
    error?: ReactNode;
    required?: boolean;
    help?: ReactNode;
    multiple?: boolean;
    options: ComboboxOption[];
    state?: "closed" | "open" | "loading" | "empty" | "selected" | "disabled";
    variant?: "single" | "multiple";
  };

export function Combobox(
  {
    appearance = "field",
    label,
    labelHidden = false,
    leading,
    error,
    help,
    required = false,
    multiple = false,
    options,
    width = "default",
    state,
    variant,
    ...unsafeProps
  }: ComboboxProps,
) {
  const errorId = useId();
  const {
    "data-state": _state,
    "data-ui-component": _component,
    "data-variant": _variant,
    ...props
  } = unsafeProps;
  const isMultiple = variant === "multiple" || multiple;
  const filter = appearance === "filter";
  const fieldLabel = labelHidden || filter
    ? <span className="sr-only">{label}</span>
    : label;
  const resolvedState = props.disabled ? "disabled" : state ?? "closed";
  const select = (
    <span className="relative flex w-full min-w-0 items-center">
      {filter && leading
        ? (
          <span className="pointer-events-none absolute left-2.5 flex text-muted-foreground [&_svg]:size-4">
            {leading}
          </span>
        )
        : null}
      <select
        data-slot="combobox-select"
        aria-busy={state === "loading" || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={cn(
          "w-full min-w-0 appearance-none rounded-md border border-input bg-transparent pr-9 text-sm shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 [&>option]:bg-popover [&>option]:text-popover-foreground",
          isMultiple ? "min-h-24 py-1 pl-3" : "h-9 min-h-(--target-min) py-1",
          filter ? "h-8 text-xs" : null,
          filter && leading ? "pl-8" : "pl-2.5",
        )}
        required={required || undefined}
        multiple={isMultiple}
        {...props}
      >
        {options.map((option) => (
          <option
            disabled={option.disabled}
            key={option.value}
            value={option.value}
          >
            {option.label}
          </option>
        ))}
      </select>
      {isMultiple ? null : (
        <ChevronDownIcon
          aria-hidden="true"
          className="pointer-events-none absolute right-3 size-4 text-muted-foreground"
        />
      )}
    </span>
  );
  const control = (
    <label
      className={cn(
        "flex min-w-0 flex-col gap-2 text-sm font-medium",
        filter ? "w-auto" : width === "short" ? "w-full max-w-80" : "w-full",
      )}
      data-slot="combobox"
      data-state={resolvedState}
      data-variant={isMultiple ? "multiple" : "single"}
    >
      {filter ? fieldLabel : (
        <span className="flex items-center gap-0.5">
          {fieldLabel}
          {required
            ? <span aria-hidden="true" className="text-destructive">*</span>
            : null}
        </span>
      )}
      {select}
      {state === "empty"
        ? (
          <span className="text-xs font-normal text-muted-foreground">
            No options available.
          </span>
        )
        : null}
    </label>
  );
  const helped = help === undefined
    ? control
    : (
      <div className="relative flex min-w-0 flex-col" data-slot="combobox-help">
        {control}
        <span className="absolute top-0 right-0">{help}</span>
      </div>
    );
  if (!error) return helped;
  return (
    <div className="flex min-w-0 flex-col gap-1" data-slot="combobox-field">
      {helped}
      <span id={errorId} className="text-xs text-destructive" role="alert">
        {error}
      </span>
    </div>
  );
}
