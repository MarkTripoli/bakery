import type { ReactNode } from "react";
import { Heading } from "../atoms/Heading.tsx";
import "../navigation.css";

export type PageHeaderProps = {
  /** The page's single `h1`. */
  title: ReactNode;
  titleTone?: "muted";
  /** Count or scope beside the title, e.g. "8 open tasks". */
  meta?: ReactNode;
  /** Route or view `Tabs` under the title row. */
  tabs?: ReactNode;
  actions?: ReactNode;
  /**
   * `titled` shows the title row (desktop, pane). `tabsOnly` keeps the `h1`
   * for assistive technology and focus but hides it visually, because the
   * phone `TopBar` already shows the same large title (Paper E8-0). `list`
   * is the p-18-0 list-page head: title and muted line, with `actions`
   * stacked beneath on phones.
   */
  variant?: "titled" | "tabsOnly" | "split" | "list";
  /** `split` and `list`: one muted line under the title. */
  subtitle?: ReactNode;
  /**
   * `split` and `list`: the page's own sentence, under the title and above
   * `subtitle` — one explanation in plain view, in place of a help button.
   */
  description?: ReactNode;
  /** `split` only: right-aligned summary, such as a status and counts. */
  summary?: ReactNode;
  actionsLayout?: "stack" | "row" | "inline";
  phoneTitle?: "hidden";
  aside?: ReactNode;
  /**
   * `list` only: no inline inset, so the title, its line and anything under
   * them start at the same left edge as the section headings and field labels
   * of the page below (a main-rail page in the shell's own gutter), instead of
   * the p-18-0 head's 24px inset that lines up with a row's text.
   */
  flush?: boolean;
  heroActions?: boolean;
  ruled?: boolean;
};

/** Title, count and tabs block that opens every product page (Paper 5J-0). */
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
    return (
      <div
        className={`bakery-page-header bakery-page-header--${variant}`}
        data-state="default"
        data-aside={variant === "list" && aside ? "true" : undefined}
        data-flush={variant === "list" && flush ? "true" : undefined}
        data-hero-actions={variant === "list" && heroActions && actions
          ? "true"
          : undefined}
        data-phone-title={phoneTitle}
        data-ruled={variant === "list" && !ruled ? "false" : undefined}
        data-ui-component="pageHeader"
        data-variant={variant}
      >
        <div className="bakery-page-header__lead">
          <Heading level="page" tone={titleTone}>{title}</Heading>
          {description
            ? <p className="bakery-page-header__description">{description}</p>
            : null}
          {subtitle
            ? variant === "list"
              ? <div className="bakery-page-header__subtitle">{subtitle}</div>
              : <p className="bakery-page-header__subtitle">{subtitle}</p>
            : null}
        </div>
        {variant === "list" && aside
          ? <div className="bakery-page-header__aside">{aside}</div>
          : null}
        {summary
          ? <div className="bakery-page-header__summary">{summary}</div>
          : null}
        {variant === "list" && actions
          ? (
            <div
              className="bakery-page-header__actions"
              data-layout={actionsLayout}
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
      className={`bakery-page-header bakery-page-header--${variant}`}
      data-state="default"
      data-ui-component="pageHeader"
      data-variant={variant}
    >
      <div className="bakery-page-header__row">
        <Heading level="page" tone={titleTone}>{title}</Heading>
        {meta ? <p className="bakery-page-header__meta">{meta}</p> : null}
        {actions
          ? <div className="bakery-page-header__actions">{actions}</div>
          : null}
      </div>
      {tabs ? <div className="bakery-page-header__tabs">{tabs}</div> : null}
    </div>
  );
}
