import { cn } from "cn";
import type { HTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/button";

export type StepGroupProps =
  & Omit<HTMLAttributes<HTMLDivElement>, "title">
  & {
    label: ReactNode;
    limit?: ReactNode;
    icon?: ReactNode;
    codeMark?: ReactNode;
    selected?: boolean;
    controls?: string;
    onSelect?: () => void;
    selectLabel?: string;
    empty?: ReactNode;
    notice?: ReactNode;
    footer?: ReactNode;
    variant?: "box" | "arm";
  };

export function StepGroup(
  {
    className,
    codeMark,
    controls,
    empty,
    footer,
    icon,
    label,
    limit,
    notice,
    onSelect,
    selectLabel,
    selected = false,
    variant = "box",
    ...props
  }: StepGroupProps,
) {
  const arm = variant === "arm";
  const headerClass = cn(
    "ui-step-group__header inline-flex min-h-8 min-w-0 items-center gap-2 border-0 bg-transparent p-0 text-start",
    arm
      ? "text-sm text-muted-foreground"
      : "text-sm font-medium text-foreground",
  );
  const heading = (
    <>
      {icon === undefined ? null : (
        <span
          aria-hidden="true"
          className="ui-step-group__icon inline-flex flex-none items-center text-muted-foreground"
        >
          {icon}
        </span>
      )}
      <span className="ui-step-group__label wrap-anywhere">{label}</span>
      {limit === undefined ? null : (
        <>
          {" "}
          <span className="ui-step-group__limit text-sm text-muted-foreground">
            {limit}
          </span>
        </>
      )}
    </>
  );
  return (
    <div
      {...props}
      className={cn(
        "ui-step-group relative box-border flex size-full min-w-0 flex-col rounded-lg",
        arm ? "border-0" : "border border-border bg-card/50",
        selected &&
          "ui-step-group--selected border-foreground shadow-[inset_0_0_0_1px_var(--color-foreground)]",
        className,
      )}
      data-selected={selected ? "true" : undefined}
      data-state={selected ? "selected" : "default"}
      data-ui-component="stepGroup"
      data-variant={variant}
    >
      <div className="ui-step-group__top flex min-w-0 items-center justify-between gap-2 px-2 py-1">
        {onSelect === undefined
          ? <span className={headerClass}>{heading}</span>
          : (
            <Button
              aria-controls={selected ? controls : undefined}
              aria-expanded={controls === undefined ? undefined : selected}
              aria-label={selectLabel}
              className={cn(
                headerClass,
                "h-auto whitespace-normal hover:bg-transparent cursor-pointer pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              )}
              onClick={onSelect}
              type="button"
              variant="ghost"
            >
              {heading}
            </Button>
          )}
        {codeMark === undefined
          ? null
          : (
            <span className="ui-step-group__code inline-flex flex-none items-center text-muted-foreground">
              {codeMark}
            </span>
          )}
      </div>
      {notice === undefined
        ? null
        : <div className="ui-step-group__notice px-2">{notice}</div>}
      {empty === undefined
        ? null
        : (
          <span className="ui-step-group__empty px-3 pb-3 text-sm text-muted-foreground">
            {empty}
          </span>
        )}
      {footer === undefined
        ? null
        : (
          <div className="ui-step-group__footer mt-auto px-3 pb-2 text-sm text-muted-foreground">
            {footer}
          </div>
        )}
    </div>
  );
}
