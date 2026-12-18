import { Fragment } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "cn";
import {
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

type SemanticOwnerAttribute =
  | "data-state"
  | "data-ui-component"
  | "data-variant";

type SemanticNativeProps<Props> =
  & Omit<Props, "className" | "style" | SemanticOwnerAttribute>
  & Partial<Record<SemanticOwnerAttribute, never>>;

export type PageHeaderProps = {
  title: ReactNode;
  titleTone?: "muted";
  meta?: ReactNode;
  tabs?: ReactNode;
  actions?: ReactNode;
  variant?: "titled" | "tabsOnly" | "split" | "list";
  subtitle?: ReactNode;
  description?: ReactNode;
  summary?: ReactNode;
  actionsLayout?: "stack" | "row" | "inline";
  phoneTitle?: "hidden";
  aside?: ReactNode;
  flush?: boolean;
  heroActions?: boolean;
  ruled?: boolean;
};

function PageTitle(
  { children, tone, hidden }: {
    children: ReactNode;
    tone?: "muted";
    hidden?: boolean;
  },
) {
  return (
    <h1
      className={cn(
        "text-3xl leading-9 font-semibold tracking-tight wrap-anywhere",
        tone === "muted" ? "text-muted-foreground" : "text-foreground",
        hidden && "sr-only",
      )}
    >
      {children}
    </h1>
  );
}

export function PageHeader(
  {
    actions,
    actionsLayout = "stack",
    aside,
    description,
    flush,
    heroActions,
    meta,
    phoneTitle,
    ruled = true,
    subtitle,
    summary,
    tabs,
    title,
    titleTone,
    variant = "titled",
  }: PageHeaderProps,
) {
  if (variant === "split" || variant === "list") {
    const list = variant === "list";
    return (
      <div
        className={cn(
          "flex flex-wrap items-start gap-4 pb-4",
          list && ruled && "border-b border-border",
          list && !flush && "px-6",
        )}
        data-slot="page-header"
        data-state="default"
        data-aside={list && aside ? "true" : undefined}
        data-flush={list && flush ? "true" : undefined}
        data-hero-actions={list && heroActions && actions ? "true" : undefined}
        data-phone-title={phoneTitle}
        data-ruled={list && !ruled ? "false" : undefined}
        data-variant={variant}
      >
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-1",
            phoneTitle === "hidden" && "max-sm:[&>h1]:sr-only",
          )}
        >
          <PageTitle tone={titleTone}>{title}</PageTitle>
          {description
            ? <p className="text-sm text-muted-foreground">{description}</p>
            : null}
          {subtitle
            ? list
              ? (
                <div className="max-w-2xl text-lg leading-8 text-subtle">
                  {subtitle}
                </div>
              )
              : (
                <p className="max-w-2xl text-lg leading-8 text-subtle">
                  {subtitle}
                </p>
              )
            : null}
        </div>
        {list && aside ? <div className="shrink-0">{aside}</div> : null}
        {summary
          ? (
            <div className="ml-auto flex shrink-0 flex-col items-end gap-1 text-sm">
              {summary}
            </div>
          )
          : null}
        {list && actions
          ? (
            <div
              className={cn(
                "flex items-center gap-2",
                actionsLayout === "stack" &&
                  "max-sm:w-full max-sm:flex-col max-sm:items-stretch",
                actionsLayout === "row" && "flex-wrap",
              )}
              data-layout={actionsLayout}
              data-slot="page-header-actions"
            >
              {actions}
            </div>
          )
          : null}
      </div>
    );
  }
  return (
    <div
      className="flex flex-col gap-3 pb-4"
      data-slot="page-header"
      data-state="default"
      data-variant={variant}
    >
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle tone={titleTone} hidden={variant === "tabsOnly"}>
          {title}
        </PageTitle>
        {meta ? <p className="text-sm text-muted-foreground">{meta}</p> : null}
        {actions
          ? <div className="ml-auto flex items-center gap-2">{actions}</div>
          : null}
      </div>
      {tabs ? <div>{tabs}</div> : null}
    </div>
  );
}

export type SettingsContentProps =
  & SemanticNativeProps<HTMLAttributes<HTMLDivElement>>
  & {
    back?: ReactNode;
    children: ReactNode;
    variant?:
      | "default"
      | "personal"
      | "preferences"
      | "access"
      | "wide"
      | "form";
  };

export function SettingsContent(
  { back, children, variant = "default", ...props }: SettingsContentProps,
) {
  return (
    <div
      {...props}
      className={cn(
        "flex w-full min-w-0 flex-col gap-7 font-sans",
        variant === "wide"
          ? "max-w-none"
          : variant === "form"
          ? "max-w-2xl"
          : "max-w-[760px]",
      )}
      data-slot="settings-content"
      data-state="default"
      data-variant={variant}
    >
      {back}
      {children}
    </div>
  );
}

export type SettingsSectionProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLElement>, "title">>
  & {
    title: ReactNode;
    note?: ReactNode;
    children: ReactNode;
    variant?: "plain" | "stack" | "card";
  };

export function SettingsSection(
  { children, note, title, variant = "plain", ...props }: SettingsSectionProps,
) {
  return (
    <section
      {...props}
      className={cn("flex flex-col", variant === "stack" ? "gap-4" : "gap-2")}
      data-slot="settings-section"
      data-state="default"
      data-variant={variant}
    >
      <h2 className="text-base font-semibold text-foreground">
        {title}
        {note
          ? (
            <span className="font-normal text-muted-foreground">
              {" · "}
              {note}
            </span>
          )
          : null}
      </h2>
      {variant === "card"
        ? (
          <div className="frost-card border bg-card shadow-(--shadcn-panel-shadow) reduced-transparency:bg-solid reduced-transparency:bg-none reduced-transparency:backdrop-filter-none rounded-lg px-4 py-2 text-card-foreground">
            {children}
          </div>
        )
        : children}
    </section>
  );
}

export type Breadcrumb = {
  href?: string;
  label: ReactNode;
  menu?: ReactNode;
};

export type BreadcrumbsProps = {
  "aria-label"?: string;
  items: Breadcrumb[];
  state?: "default" | "focus";
  variant?: "full" | "collapsed";
};

export function Breadcrumbs(
  {
    "aria-label": ariaLabel = "Breadcrumb",
    items,
    state = "default",
    variant = "full",
  }: BreadcrumbsProps,
) {
  return (
    <nav
      aria-label={ariaLabel}
      data-slot="breadcrumbs"
      data-state={state}
      data-variant={variant}
    >
      <BreadcrumbList>
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <Fragment key={index}>
              <BreadcrumbItem>
                {last || !item.href
                  ? (
                    <span
                      aria-current={last ? "page" : undefined}
                      className={cn(last && "text-foreground")}
                    >
                      {item.label}
                    </span>
                  )
                  : (
                    <BreadcrumbLink href={item.href}>
                      {item.label}
                    </BreadcrumbLink>
                  )}
                {item.menu}
              </BreadcrumbItem>
              {last ? null : <BreadcrumbSeparator />}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </nav>
  );
}
