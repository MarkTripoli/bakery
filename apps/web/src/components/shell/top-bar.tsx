import { Fragment, type ReactNode } from "react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

export type Crumb = { readonly href?: string; readonly label: ReactNode };

export function ShellBreadcrumbs(
  { items, label }: {
    readonly items: readonly Crumb[];
    readonly label: string;
  },
) {
  return (
    <Breadcrumb aria-label={label}>
      <BreadcrumbList className="min-w-0 flex-nowrap gap-1.5 text-[1.03125rem]/6 font-medium whitespace-nowrap">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <Fragment key={index}>
              <BreadcrumbItem className="min-w-0">
                {last || !item.href
                  ? (
                    <BreadcrumbPage
                      aria-current={last ? "page" : undefined}
                      aria-disabled={undefined}
                      role={undefined}
                      className="block max-w-80 min-w-0 truncate font-medium"
                    >
                      {item.label}
                    </BreadcrumbPage>
                  )
                  : (
                    <BreadcrumbLink
                      href={item.href}
                      className="inline-flex items-center gap-1 text-muted-foreground no-underline underline-offset-4 hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline [&_svg]:size-4"
                    >
                      {item.label}
                    </BreadcrumbLink>
                  )}
              </BreadcrumbItem>
              {last
                ? null
                : (
                  <BreadcrumbSeparator className="text-muted-foreground/70">
                    /
                  </BreadcrumbSeparator>
                )}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function TopBar(
  { actions, breadcrumbs, search, title, variant }: {
    readonly search?: ReactNode;
    readonly breadcrumbs?: ReactNode;
    readonly title?: ReactNode;
    readonly actions?: ReactNode;
    readonly variant: "bar" | "title";
  },
) {
  return (
    <div
      data-slot="top-bar"
      data-variant={variant}
      className="box-border flex h-full w-full min-w-0 flex-wrap items-center gap-3 font-sans"
    >
      {search
        ? (
          <div
            data-slot="top-bar-search"
            className="order-2 flex max-w-[26rem] min-w-48 flex-[1_1_12rem] justify-center max-lg:hidden"
          >
            {search}
          </div>
        )
        : null}
      <div
        className={search
          ? "order-1 min-w-0 flex-1 basis-0 [&_[data-slot=breadcrumb-item]:last-child]:min-w-0 [&_[data-slot=breadcrumb-list]]:flex-nowrap [&_[data-slot=breadcrumb-list]]:whitespace-nowrap [&_[data-slot=breadcrumb-page]]:truncate"
          : "order-1 min-w-0 flex-1"}
      >
        {variant === "title"
          ? (
            <p
              data-slot="top-bar-title"
              className="m-0 text-[1.03125rem]/6 font-medium text-foreground"
            >
              {title}
            </p>
          )
          : breadcrumbs}
      </div>
      {actions
        ? (
          <div
            className={search
              ? "order-3 flex max-w-full min-w-max flex-1 basis-0 flex-wrap items-center justify-end gap-3"
              : "order-3 flex max-w-full shrink-0 flex-wrap items-center gap-3"}
          >
            {actions}
          </div>
        )
        : null}
    </div>
  );
}
