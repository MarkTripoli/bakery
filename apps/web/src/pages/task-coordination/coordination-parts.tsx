import type { ReactNode } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
} from "@/components/ui/breadcrumb";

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
      className="flex flex-col gap-3 pt-2"
      data-state="default"
      data-ui-component="pageHeader"
      data-variant="split"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="m-0 text-3xl leading-9 font-semibold tracking-tight text-foreground wrap-anywhere">
          {title}
        </h1>
        {description
          ? (
            <p className="m-0 max-w-2xl text-lg leading-8 text-subtle">
              {description}
            </p>
          )
          : null}
        {subtitle
          ? <div className="m-0 text-sm text-subtle">{subtitle}</div>
          : null}
      </div>
      {summary
        ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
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
