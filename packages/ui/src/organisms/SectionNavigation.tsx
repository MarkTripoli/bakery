import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { IconGlyph } from "../atoms/IconGlyph.tsx";
import { Skeleton } from "../atoms/Skeleton.tsx";
import "../navigation.css";

export type SectionNavigationItem = {
  id: string;
  label: ReactNode;
  href: string;
  /** Detail and action routes that retain this item's selected parent. */
  matches?: readonly string[];
};

/** A labelled run of links; the heading names the group for every reader. */
export type SectionNavigationGroup = {
  id: string;
  heading: ReactNode;
  items: readonly SectionNavigationItem[];
};

export type SectionNavigationProps = {
  /** The links when the section has no groups. */
  items?: readonly SectionNavigationItem[];
  /**
   * Links under non-interactive headings, in order. Each group is its own
   * labelled list; a narrow menu keeps the same groups in one sheet.
   */
  groups?: readonly SectionNavigationGroup[];
  currentPath: string;
  label: string;
  heading?: ReactNode;
  narrowMode: "index" | "menu";
  state?: "default" | "selected" | "returning";
  loading?: boolean;
  loadingLabel?: string;
  variant?: "sidebar" | "index" | "menu";
  onNavigate?: (
    event: MouseEvent<HTMLAnchorElement>,
    item: SectionNavigationItem,
  ) => void;
};

type SectionLinkClick = (
  event: MouseEvent<HTMLAnchorElement>,
  item: SectionNavigationItem,
) => void;

function comparablePath(path: string) {
  if (!path.startsWith("/")) return path;
  return path.split(/[?#]/, 1)[0] || "/";
}

function isSelected(item: SectionNavigationItem, currentPath: string) {
  const paths = [item.href, ...(item.matches ?? [])].map(comparablePath);
  const normalizedCurrentPath = comparablePath(currentPath);
  return paths.some((path) =>
    path === normalizedCurrentPath ||
    (path !== "/" && normalizedCurrentPath.startsWith(`${path}/`))
  );
}

function SectionLinks(
  {
    currentPath,
    items = [],
    groups,
    loading = false,
    loadingLabel,
    onClick,
  }: Pick<SectionNavigationProps, "items" | "groups" | "currentPath"> & {
    loading?: boolean;
    loadingLabel?: string;
    onClick?: SectionLinkClick;
  },
) {
  const headingPrefix = useId();
  if (loading) {
    return (
      <div aria-busy="true" aria-label={loadingLabel} role="status">
        <ul aria-hidden="true" className="bakery-section-navigation__list">
          {[0, 1, 2, 3, 4].map((row) => (
            <li className="bakery-section-navigation__placeholder" key={row}>
              <Skeleton shape="text" />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (groups) {
    return (
      <>
        {groups.map((group) => {
          const headingId = `${headingPrefix}-${group.id}`;
          return (
            <div className="bakery-section-navigation__group" key={group.id}>
              <div
                className="bakery-section-navigation__heading"
                id={headingId}
              >
                {group.heading}
              </div>
              <ul
                aria-labelledby={headingId}
                className="bakery-section-navigation__list"
              >
                {linkItems(group.items, currentPath, onClick)}
              </ul>
            </div>
          );
        })}
      </>
    );
  }
  return (
    <ul className="bakery-section-navigation__list">
      {linkItems(items, currentPath, onClick)}
    </ul>
  );
}

function linkItems(
  items: readonly SectionNavigationItem[],
  currentPath: string,
  onClick?: SectionLinkClick,
) {
  return (
    <>
      {items.map((item) => {
        const selected = isSelected(item, currentPath);
        return (
          <li key={item.id}>
            <a
              aria-current={selected ? "page" : undefined}
              className="bakery-section-navigation__link"
              href={item.href}
              onClick={onClick ? (event) => onClick(event, item) : undefined}
            >
              {item.label}
            </a>
          </li>
        );
      })}
    </>
  );
}

/** One ordered section model, rendered as a rail or compact native disclosure. */
export function SectionNavigation(
  {
    currentPath,
    items,
    groups,
    label,
    heading,
    narrowMode,
    onNavigate,
    state = "default",
    loading = false,
    loadingLabel,
    variant,
  }: SectionNavigationProps,
) {
  const resolvedMode = variant === "index" || variant === "menu"
    ? variant
    : narrowMode;
  const resolvedVariant = variant ?? "sidebar";
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  // A phone shows where you are, not the name of the menu: the summary carries
  // the current page and a chevron that flips while the menu is open.
  const [menuOpen, setMenuOpen] = useState(false);
  const currentItem = [
    ...(items ?? []),
    ...(groups ?? []).flatMap((group) => group.items),
  ].find((item) => isSelected(item, currentPath));
  const summaryLabel = currentItem?.label ?? label;
  // The accessible name has to be text: a label is a node, so only a string
  // one can extend the menu's own name.
  // A label is usually an <I18nText> node, so the page name is only known as
  // text once it has rendered. Read it back to name the control.
  const labelRef = useRef<HTMLSpanElement>(null);
  const [summaryText, setSummaryText] = useState("");
  useEffect(() => {
    setSummaryText(labelRef.current?.textContent?.trim() ?? "");
  }, [currentPath]);
  const summaryName = summaryText === "" ? label : `${label}, ${summaryText}`;
  useEffect(() => {
    const node = detailsRef.current;
    if (node === null) return;
    const sync = () => setMenuOpen(node.open);
    sync();
    node.addEventListener("toggle", sync);
    return () => node.removeEventListener("toggle", sync);
  }, []);
  const handleMenuNavigate: SectionLinkClick = (event, item) => {
    const target = new URL(event.currentTarget.href, document.baseURI);
    const remainsOnCurrentDocument =
      target.origin === globalThis.location.origin &&
      target.pathname === globalThis.location.pathname &&
      target.search === globalThis.location.search;
    onNavigate?.(event, item);
    detailsRef.current?.removeAttribute("open");
    if (event.defaultPrevented) {
      summaryRef.current?.focus();
    } else if (remainsOnCurrentDocument) {
      globalThis.requestAnimationFrame(() => summaryRef.current?.focus());
    }
  };
  return (
    <>
      <nav
        aria-label={label}
        className="bakery-section-navigation"
        data-state={state}
        data-variant={resolvedVariant}
        data-ui-component="sectionNavigation"
      >
        {heading
          ? <div className="bakery-section-navigation__heading">{heading}</div>
          : null}
        <SectionLinks
          currentPath={currentPath}
          loading={loading}
          loadingLabel={loadingLabel}
          groups={groups}
          items={items}
          onClick={onNavigate}
        />
      </nav>
      {resolvedMode === "index"
        ? (
          <nav
            aria-label={label}
            className="bakery-section-navigation__narrow-index"
            data-state={state}
            data-variant="index"
            data-ui-component="sectionNavigation"
          >
            <SectionLinks
              currentPath={currentPath}
              loading={loading}
              loadingLabel={loadingLabel}
              groups={groups}
              items={items}
              onClick={onNavigate}
            />
          </nav>
        )
        : (
          <details
            className="bakery-section-navigation__mobile"
            data-state={state}
            data-variant="menu"
            data-ui-component="sectionNavigation"
            ref={detailsRef}
          >
            <summary
              aria-label={summaryName}
              className="bakery-section-navigation__summary"
              data-open={menuOpen ? "true" : "false"}
              ref={summaryRef}
            >
              <span
                className="bakery-section-navigation__summary-label"
                ref={labelRef}
              >
                {summaryLabel}
              </span>
              <IconGlyph
                name={menuOpen ? "chevron-up" : "chevron-down"}
              />
            </summary>
            <nav aria-label={label}>
              <SectionLinks
                currentPath={currentPath}
                loading={loading}
                loadingLabel={loadingLabel}
                groups={groups}
                items={items}
                onClick={handleMenuNavigate}
              />
            </nav>
          </details>
        )}
    </>
  );
}
