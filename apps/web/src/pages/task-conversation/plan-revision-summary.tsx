import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

export type PlanRevisionStep = {
  id: string;
  title: string;
  detail?: string;
};

const STATUS_CLASS = {
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100",
  neutral: "border-border text-muted-foreground",
  success:
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100",
  destructive: "border-destructive/30 bg-destructive/10 text-destructive",
} as const;

export function PlanRevisionSummary(
  { revision, state = "current", status, steps, stepsLabel, title }: Readonly<{
    stepsLabel: string;
    steps: readonly PlanRevisionStep[];
    revision: ReactNode;
    status?: { label: string; tone: keyof typeof STATUS_CLASS };
    title?: ReactNode;
    state?: "current" | "muted";
  }>,
) {
  return (
    <section
      className="flex min-w-0 flex-col gap-3 text-sm"
      data-state={state}
      data-ui-component="planRevisionSummary"
      data-variant="default"
    >
      <header className="flex flex-col gap-1">
        {title === undefined
          ? null
          : <h3 className="text-sm font-medium">{title}</h3>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{revision}</span>
          {status === undefined
            ? null
            : (
              <Badge variant="outline" className={STATUS_CLASS[status.tone]}>
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-current"
                />
                {status.label}
              </Badge>
            )}
        </div>
      </header>
      <ol
        aria-label={stepsLabel}
        className="m-0 flex list-none flex-col gap-2 p-0 data-[state=muted]:text-muted-foreground"
        data-state={state}
      >
        {steps.map((step, index) => (
          <li
            className="flex flex-col gap-0.5"
            data-detailed={step.detail ? "true" : undefined}
            key={step.id}
          >
            <span className="font-medium">
              {`${index + 1}. ${step.title}`}
            </span>
            {step.detail
              ? <span className="text-muted-foreground">{step.detail}</span>
              : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
