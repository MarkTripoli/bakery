import type { MouseEvent, ReactNode } from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import "../navigation.css";

export type SidebarRecentItem = {
  id: string;
  label: ReactNode;
  href: string;
};

export type SidebarAction = {
  label: string;
  hint?: string;
  onSelect: () => void;
};

export type SidebarNavProps = {
  workspace?: ReactNode;
  collapse?: ReactNode;
  newTask?: SidebarAction;
  search?: SidebarAction;
  navigation: ReactNode;
  recent?: {
    label: string;
    items: readonly SidebarRecentItem[];
  };
  footer?: ReactNode;
  note?: ReactNode;
  onNavigate?: (
    event: MouseEvent<HTMLAnchorElement>,
    item: { readonly href: string },
  ) => void;
  variant?: "labelled" | "compact" | "drawer";
};

export function SidebarNav(
  {
    collapse,
    footer,
    navigation,
    newTask,
    note,
    onNavigate,
    recent,
    search,
    variant = "labelled",
    workspace,
  }: SidebarNavProps,
) {
  const showRecent = variant !== "compact" && recent &&
    recent.items.length > 0;
  const iconOnly = variant === "compact";
  return (
    <div
      className={`bakery-sidebar bakery-sidebar--${variant}`}
      data-state="default"
      data-ui-component="sidebarNav"
      data-variant={variant}
    >
      {workspace || collapse
        ? (
          <div className="bakery-sidebar__top">
            {workspace
              ? <div className="bakery-sidebar__workspace">{workspace}</div>
              : null}
            {collapse}
          </div>
        )
        : null}
      {newTask || search
        ? (
          <div className="bakery-sidebar__actions">
            {newTask
              ? (
                <button
                  aria-label={iconOnly ? newTask.label : undefined}
                  className="bakery-sidebar__action bakery-sidebar__action--primary"
                  onClick={newTask.onSelect}
                  title={iconOnly ? newTask.label : undefined}
                  type="button"
                >
                  <IconGlyph name="plus" size="small" />
                  <span className="bakery-sidebar__action-label">
                    {newTask.label}
                  </span>
                  {newTask.hint
                    ? (
                      <kbd className="bakery-sidebar__action-hint">
                        {newTask.hint}
                      </kbd>
                    )
                    : null}
                </button>
              )
              : null}
            {search
              ? (
                <button
                  aria-label={iconOnly ? search.label : undefined}
                  className="bakery-sidebar__action"
                  onClick={search.onSelect}
                  title={iconOnly ? search.label : undefined}
                  type="button"
                >
                  <IconGlyph name="search" size="small" />
                  <span className="bakery-sidebar__action-label">
                    {search.label}
                  </span>
                  {search.hint
                    ? (
                      <kbd className="bakery-sidebar__action-hint">
                        {search.hint}
                      </kbd>
                    )
                    : null}
                </button>
              )
              : null}
          </div>
        )
        : null}
      {navigation}
      {showRecent
        ? (
          <nav aria-label={recent.label} className="bakery-sidebar__recent">
            <p aria-hidden="true" className="bakery-sidebar__section-label">
              {recent.label}
            </p>
            <ul className="bakery-sidebar__recent-list">
              {recent.items.map((item) => (
                <li key={item.id}>
                  <a
                    className="bakery-sidebar__recent-link"
                    href={item.href}
                    onClick={(event) => onNavigate?.(event, item)}
                    title={typeof item.label === "string"
                      ? item.label
                      : undefined}
                  >
                    <IconGlyph name="terminal" size="small" />
                    <span
                      className="bakery-sidebar__recent-title"
                      data-rail="truncation-allowed"
                    >
                      {item.label}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )
        : null}
      <div aria-hidden="true" className="bakery-sidebar__spacer" />
      {footer ? <div className="bakery-sidebar__footer">{footer}</div> : null}
      {note && variant !== "compact"
        ? <p className="bakery-sidebar__note">{note}</p>
        : null}
    </div>
  );
}
