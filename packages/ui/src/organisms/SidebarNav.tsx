import type { MouseEvent, ReactNode } from "react";
import { IconGlyph, type IconGlyphName } from "../atoms/IconGlyph.tsx";
import "../navigation.css";

export type SidebarRecentStatus =
  | "waiting"
  | "running"
  | "queued"
  | "done"
  | "failed";

export type SidebarRecentItem = {
  id: string;
  label: ReactNode;
  href: string;
  status?: SidebarRecentStatus;
  statusLabel?: string;
  current?: boolean;
};

export type SidebarAction = {
  label: string;
  hint?: string;
  selected?: boolean;
  onSelect: () => void;
};

export type SidebarNavProps = {
  workspace?: ReactNode;
  collapse?: ReactNode;
  newTask?: SidebarAction;
  navigation: ReactNode;
  recent?: {
    label: string;
    items: readonly SidebarRecentItem[];
    all?: { label: string; href: string };
  };
  secondaryNavigation?: ReactNode;
  footer?: ReactNode;
  note?: ReactNode;
  onNavigate?: (
    event: MouseEvent<HTMLAnchorElement>,
    item: { readonly href: string },
  ) => void;
  variant?: "labelled" | "compact" | "drawer";
};

const RECENT_GLYPHS: Record<SidebarRecentStatus, IconGlyphName> = {
  waiting: "half-disc",
  running: "circle-dot",
  queued: "circle-dashed",
  done: "circle-check",
  failed: "circle-alert",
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
    secondaryNavigation,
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
      {newTask
        ? (
          <button
            aria-current={newTask.selected ? "page" : undefined}
            aria-label={iconOnly ? newTask.label : undefined}
            className="bakery-sidebar__action"
            onClick={newTask.onSelect}
            title={iconOnly ? newTask.label : undefined}
            type="button"
          >
            <IconGlyph name="compose" />
            <span
              className="bakery-sidebar__action-label"
              data-rail="truncation-allowed"
            >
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
      <div className="bakery-sidebar__scroll">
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
                      aria-current={item.current ? "page" : undefined}
                      className="bakery-sidebar__recent-link"
                      href={item.href}
                      onClick={(event) => onNavigate?.(event, item)}
                      title={typeof item.label === "string"
                        ? item.label
                        : undefined}
                    >
                      <span
                        className="bakery-sidebar__recent-status"
                        data-status={item.status ?? "queued"}
                      >
                        <IconGlyph
                          name={RECENT_GLYPHS[item.status ?? "queued"]}
                          size="small"
                        />
                      </span>
                      <span
                        className="bakery-sidebar__recent-title"
                        data-rail="truncation-allowed"
                      >
                        {item.label}
                      </span>
                      {item.statusLabel
                        ? (
                          <span className="bakery-visually-hidden">
                            {item.statusLabel}
                          </span>
                        )
                        : null}
                    </a>
                  </li>
                ))}
                {recent.all
                  ? (
                    <li>
                      <a
                        className="bakery-sidebar__recent-link bakery-sidebar__recent-link--all"
                        href={recent.all.href}
                        onClick={(event) => onNavigate?.(event, recent.all!)}
                      >
                        {recent.all.label}
                      </a>
                    </li>
                  )
                  : null}
              </ul>
            </nav>
          )
          : null}
      </div>
      {secondaryNavigation || footer
        ? (
          <div className="bakery-sidebar__bottom">
            {secondaryNavigation}
            {footer
              ? <div className="bakery-sidebar__footer">{footer}</div>
              : null}
          </div>
        )
        : null}
      {note && variant !== "compact"
        ? <p className="bakery-sidebar__note">{note}</p>
        : null}
    </div>
  );
}
