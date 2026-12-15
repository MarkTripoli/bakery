import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export function fieldDescription(
  htmlFor: string,
  error: ReactNode,
  hint: ReactNode,
) {
  return error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined;
}

export function FormField(
  { label, htmlFor, hint, error, counter, required = false, children }:
    Readonly<{
      label: ReactNode;
      htmlFor: string;
      hint?: ReactNode;
      error?: ReactNode;
      counter?: Readonly<{ text: ReactNode; over: boolean }>;
      required?: boolean;
      children: ReactNode;
    }>,
) {
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-slot="form-field"
      data-state={error ? "invalid" : "default"}
    >
      <Label htmlFor={htmlFor}>
        {label}
        {required
          ? <span aria-hidden="true" className="text-destructive">*</span>
          : null}
      </Label>
      {children}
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
      {counter === undefined ? null : (
        <p
          aria-live="off"
          data-over={counter.over ? "" : undefined}
          className={cn(
            "text-xs text-muted-foreground",
            counter.over ? "text-destructive" : null,
          )}
        >
          {counter.text}
        </p>
      )}
    </div>
  );
}
