import { cn } from "cn";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/button";

export type StepCardTone = "needs" | "problem";

export type StepCardProps =
  & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title">
  & {
    title: ReactNode;
    kind?: ReactNode;
    summary?: ReactNode;
    icon?: ReactNode;
    selected?: boolean;
    controls?: string;
    needsSetup?: boolean;
    tone?: StepCardTone;
    needsSetupLabel?: ReactNode;
    writtenInCode?: ReactNode;
    codeMark?: ReactNode;
    detail?: ReactNode;
    faded?: boolean;
  };

const smallLine = "text-sm text-muted-foreground wrap-anywhere";

const TONE_CARD: Readonly<Record<StepCardTone, string>> = {
  needs:
    "border-orange-500/70 shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-orange-500)_12%,transparent)] hover:border-orange-500",
  problem:
    "border-destructive/70 shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-destructive)_10%,transparent)] hover:border-destructive",
};

const TONE_LINE: Readonly<Record<StepCardTone, string>> = {
  needs: "text-orange-600 dark:text-orange-400",
  problem: "text-destructive",
};

export function StepCard(
  {
    className,
    codeMark,
    controls,
    detail,
    icon,
    kind,
    needsSetup = false,
    tone = "needs",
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
        "ui-step-card h-auto justify-start disabled:opacity-100 whitespace-normal font-normal flex w-72 max-w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-start text-card-foreground hover:border-foreground/40 hover:bg-card focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring",
        needsSetup && cn("ui-step-card--needs-setup", TONE_CARD[tone]),
        selected &&
          "ui-step-card--selected border-foreground/70 shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-foreground)_8%,transparent)] hover:border-foreground/70",
        faded && "border-dashed bg-transparent opacity-55",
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
      data-tone={needsSetup ? tone : undefined}
      data-ui-component="stepCard"
      data-variant="card"
      type="button"
      variant="ghost"
    >
      {icon === undefined ? null : (
        <span
          aria-hidden="true"
          className="ui-step-card__icon inline-flex size-8 flex-none items-center justify-center rounded-md bg-muted text-muted-foreground"
        >
          {icon}
        </span>
      )}
      <span className="ui-step-card__body flex min-w-0 flex-auto flex-col">
        {kind === undefined ? null : (
          <span
            className="ui-step-card__kind text-[0.6875rem] leading-4 tracking-[0.08em] text-muted-foreground uppercase"
            data-step-kind="true"
          >
            {kind}
          </span>
        )}
        <span className="ui-step-card__title text-sm font-medium wrap-anywhere">
          {title}
        </span>
        <span
          className={needsSetup
            ? cn(
              "ui-step-card__needs-setup text-xs wrap-anywhere",
              TONE_LINE[tone],
            )
            : "ui-step-card__summary text-xs text-muted-foreground wrap-anywhere"}
        >
          {needsSetup ? needsSetupLabel : summary}
        </span>
        {detail === undefined
          ? null
          : (
            <span className="ui-step-card__detail text-xs text-muted-foreground">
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
          <span className="ui-step-card__code inline-flex flex-none items-center self-start pt-0.5 text-muted-foreground">
            {codeMark}
          </span>
        )}
    </Button>
  );
}
