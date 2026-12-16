import { Children, type HTMLAttributes, type ReactNode } from "react";
import {
  CheckIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  EllipsisIcon,
  XIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

export type StepItemStatus =
  | "done"
  | "failed"
  | "running"
  | "waiting"
  | "upcoming"
  | "unknown";

export type StepListProps = HTMLAttributes<HTMLOListElement> & {
  label: string;
  children: ReactNode;
};

export function StepList(
  { children, className, label, ...props }: StepListProps,
) {
  return (
    <ol
      aria-label={label}
      className={cn("flex flex-col", className)}
      {...props}
      data-slot="step-list"
      data-state="default"
      data-variant="default"
    >
      {children}
    </ol>
  );
}

export type StepItemProps = Omit<HTMLAttributes<HTMLLIElement>, "title"> & {
  status: StepItemStatus;
  statusLabel: string;
  title: ReactNode;
  summary?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  group?: ReactNode;
  number?: number;
  marker?: string;
};

const MARK_TONE: Record<StepItemStatus, string> = {
  done: "border-emerald-600 bg-emerald-600 text-white",
  failed: "border-destructive bg-destructive text-white",
  waiting: "border-amber-500 bg-amber-500 text-white",
  running: "border-primary bg-primary text-primary-foreground",
  unknown: "border-muted-foreground text-muted-foreground",
  upcoming: "border-border text-muted-foreground",
};

const MARK_ICON = {
  done: CheckIcon,
  failed: XIcon,
  running: EllipsisIcon,
  waiting: CircleAlertIcon,
  unknown: CircleHelpIcon,
} as const;

function StepMark(
  { marker, number, status }: {
    marker?: string;
    number?: number;
    status: StepItemStatus;
  },
) {
  if (number !== undefined) return number;
  if (marker !== undefined) return marker;
  if (status === "upcoming") return null;
  const Mark = MARK_ICON[status];
  return <Mark className="size-4" />;
}

export function StepItem(
  {
    action,
    children,
    className,
    group,
    marker,
    number,
    status,
    statusLabel,
    summary,
    title,
    ...props
  }: StepItemProps,
) {
  const numbered = number !== undefined || marker !== undefined;
  const muted = status === "upcoming" && !numbered;
  return (
    <>
      {group === undefined
        ? null
        : (
          <li className="pt-4 pb-1" data-slot="step-item-group">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {group}
            </h3>
          </li>
        )}
      <li
        className={cn(
          "flex items-start gap-3 border-b py-3 last:border-b-0",
          className,
        )}
        {...props}
        data-numbered={numbered ? "true" : undefined}
        data-slot="step-item"
        data-state={status}
        data-variant="default"
      >
        <span
          className={cn(
            "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
            numbered ? "border-border text-foreground" : MARK_TONE[status],
          )}
          data-slot="step-item-mark"
        >
          <span aria-hidden="true">
            <StepMark marker={marker} number={number} status={status} />
          </span>
          <span className="sr-only">{statusLabel}</span>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div
            className={cn(
              "text-sm font-medium",
              muted && "text-muted-foreground",
            )}
            data-slot="step-item-title"
          >
            {title}
          </div>
          {summary
            ? (
              <div
                className={cn(
                  "text-sm text-muted-foreground",
                  status === "waiting" && "text-foreground",
                )}
                data-slot="step-item-summary"
              >
                {summary}
              </div>
            )
            : null}
          {Children.toArray(children).length > 0
            ? (
              <div
                className="mt-2 flex flex-col gap-2"
                data-slot="step-item-detail"
              >
                {children}
              </div>
            )
            : null}
        </div>
        {action
          ? (
            <div className="shrink-0" data-slot="step-item-action">
              {action}
            </div>
          )
          : null}
      </li>
    </>
  );
}
