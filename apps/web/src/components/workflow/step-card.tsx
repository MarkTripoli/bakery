import { cn } from "cn";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/button";

export type StepCardProps =
  & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title">
  & {
    title: ReactNode;
    summary?: ReactNode;
    icon?: ReactNode;
    selected?: boolean;
    controls?: string;
    needsSetup?: boolean;
    needsSetupLabel?: ReactNode;
    writtenInCode?: ReactNode;
    codeMark?: ReactNode;
    detail?: ReactNode;
    faded?: boolean;
  };

const smallLine = "text-sm text-muted-foreground wrap-anywhere";

export function StepCard(
  {
    className,
    codeMark,
    controls,
    detail,
    icon,
    needsSetup = false,
    faded = false,
    needsSetupLabel,
    selected = false,
    summary,
    title,
    writtenInCode,
    ...props
  }: StepCardProps,
) {
  return (
    <Button
      {...props}
      aria-controls={selected ? controls : undefined}
      aria-expanded={controls === undefined ? undefined : selected}
      className={cn(
        "ui-step-card h-auto justify-start disabled:opacity-100 whitespace-normal font-normal flex w-full min-w-[min(18rem,100%)] max-w-72 cursor-pointer items-start gap-2 rounded-md border border-border bg-card p-2 text-start text-card-foreground shadow-sm hover:border-foreground/40 hover:bg-card focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring",
        selected &&
          "ui-step-card--selected border-foreground shadow-[inset_0_0_0_1px_var(--color-foreground)] hover:border-foreground",
        needsSetup &&
          "ui-step-card--needs-setup border-destructive outline-2 outline-offset-1 outline-(--status-red)",
        faded && "opacity-60",
        className,
      )}
      data-faded={faded ? "true" : undefined}
      data-needs-setup={needsSetup ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-state={needsSetup
        ? "needs-setup"
        : selected
        ? "selected"
        : "default"}
      data-ui-component="stepCard"
      data-variant="card"
      type="button"
      variant="ghost"
    >
      {icon === undefined ? null : (
        <span
          aria-hidden="true"
          className="ui-step-card__icon inline-flex size-8 flex-none items-center justify-center rounded-sm bg-muted text-muted-foreground"
        >
          {icon}
        </span>
      )}
      <span className="ui-step-card__body flex min-w-0 flex-auto flex-col gap-0.5">
        <span className="ui-step-card__title text-base wrap-anywhere">
          {title}
        </span>
        <span
          className={needsSetup
            ? "ui-step-card__needs-setup text-sm text-destructive wrap-anywhere"
            : cn("ui-step-card__summary", smallLine)}
        >
          {needsSetup ? needsSetupLabel : summary}
        </span>
        {detail === undefined
          ? null
          : (
            <span className="ui-step-card__detail text-sm text-muted-foreground">
              {detail}
            </span>
          )}
        {writtenInCode === undefined
          ? null
          : (
            <span className={cn("ui-step-card__written", smallLine)}>
              {writtenInCode}
            </span>
          )}
      </span>
      {codeMark === undefined
        ? null
        : (
          <span className="ui-step-card__code inline-flex flex-none items-center pt-0.5 text-muted-foreground">
            {codeMark}
          </span>
        )}
    </Button>
  );
}
