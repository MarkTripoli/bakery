import type { HTMLAttributes, ReactNode } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
} from "@/components/ui/breadcrumb";
import { cn } from "@/lib/utils";

export function Breadcrumbs(
  { items }: Readonly<{ items: readonly { label: ReactNode }[] }>,
) {
  return (
    <Breadcrumb
      aria-label="Breadcrumb"
      data-ui-component="breadcrumbs"
      data-state="default"
      data-variant="full"
    >
      <BreadcrumbList>
        {items.map((item, index) => (
          <BreadcrumbItem key={index}>
            <span
              aria-current={index === items.length - 1 ? "page" : undefined}
            >
              {item.label}
            </span>
          </BreadcrumbItem>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function PageHeader(
  { title, subtitle, description, summary }: Readonly<{
    title: ReactNode;
    subtitle?: ReactNode;
    description?: ReactNode;
    summary?: ReactNode;
  }>,
) {
  return (
    <div
      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-border pb-4"
      data-state="default"
      data-ui-component="pageHeader"
      data-variant="split"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="m-0 text-xl font-semibold text-foreground">{title}</h1>
        {description
          ? <p className="m-0 text-sm text-foreground/70">{description}</p>
          : null}
        {subtitle
          ? <p className="m-0 text-sm text-foreground/70">{subtitle}</p>
          : null}
      </div>
      {summary
        ? (
          <div className="flex flex-col items-end gap-1 text-end">
            {summary}
          </div>
        )
        : null}
    </div>
  );
}

export function TopBar(
  { leading, actions }: Readonly<{
    leading?: ReactNode;
    actions?: ReactNode;
  }>,
) {
  return (
    <div
      className="flex min-h-12 items-center gap-2"
      data-state="default"
      data-ui-component="topBar"
      data-variant="compact"
    >
      {leading ? <div className="flex items-center">{leading}</div> : null}
      <div className="min-w-0 flex-1" />
      {actions
        ? <div className="flex items-center gap-2">{actions}</div>
        : null}
    </div>
  );
}

export function StackedRow(
  { children, title, className, ...props }:
    & Omit<HTMLAttributes<HTMLElement>, "title">
    & { children?: ReactNode; title: ReactNode },
) {
  return (
    <article
      className={cn(
        "flex gap-3 border-b border-border px-4 py-3",
        className,
      )}
      {...props}
      data-state="default"
      data-ui-component="stackedRow"
      data-variant="default"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-foreground">{title}</span>
        </div>
        {children}
      </div>
    </article>
  );
}
