import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "cn";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Skeleton } from "./skeleton.tsx";

export type SectionNavigationItem = {
  readonly id: string;
  readonly label: ReactNode;
  readonly href: string;
  readonly matches?: readonly string[];
};

export type SectionNavigationGroup = {
  readonly id: string;
  readonly heading: ReactNode;
  readonly items: readonly SectionNavigationItem[];
};

export type SectionNavigate = (
  event: MouseEvent<HTMLAnchorElement>,
  item: SectionNavigationItem,
) => void;

type SectionNavigationProps = {
  readonly items?: readonly SectionNavigationItem[];
  readonly groups?: readonly SectionNavigationGroup[];
  readonly currentPath: string;
  readonly label: string;
  readonly heading?: ReactNode;
  readonly narrowMode: "index" | "menu";
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly surface?: "muted" | "page";
  readonly variant?: "sidebar" | "index" | "menu";
  readonly onNavigate?: SectionNavigate;
};

function comparablePath(path: string) {
  if (!path.startsWith("/")) return path;
  return path.split(/[?#]/, 1)[0] || "/";
}

function isSelected(item: SectionNavigationItem, currentPath: string) {
  const current = comparablePath(currentPath);
  return [item.href, ...(item.matches ?? [])].map(comparablePath).some((
    path,
  ) => path === current || (path !== "/" && current.startsWith(`${path}/`)));
}

const headingClass =
  "px-3 pt-4 pb-1.5 text-sm font-medium text-muted-foreground wrap-anywhere";

const listClass = "m-0 grid list-none gap-1 p-0";

function SectionLinks(
  { currentPath, groups, items = [], loading, loadingLabel, onClick }: {
    readonly currentPath: string;
    readonly groups?: readonly SectionNavigationGroup[];
    readonly items?: readonly SectionNavigationItem[];
    readonly loading: boolean;
    readonly loadingLabel?: string;
    readonly onClick?: SectionNavigate;
  },
) {
  const headingPrefix = useId();
  if (loading) {
    return (
      <div aria-busy="true" aria-label={loadingLabel} role="status">
        <ul aria-hidden="true" className={listClass}>
          {[0, 1, 2, 3, 4].map((row) => (
            <li className="px-3 py-1.5" key={row}>
              <Skeleton className="h-4" />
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
            <div data-slot="section-navigation-group" key={group.id}>
              <div
                className={headingClass}
                data-slot="section-navigation-heading"
                id={headingId}
              >
                {group.heading}
              </div>
              <ul aria-labelledby={headingId} className={listClass}>
                {linkItems(group.items, currentPath, onClick)}
              </ul>
            </div>
          );
        })}
      </>
    );
  }
  return <ul className={listClass}>{linkItems(items, currentPath, onClick)}
  </ul>;
}

function linkItems(
  items: readonly SectionNavigationItem[],
  currentPath: string,
  onClick?: SectionNavigate,
) {
  return items.map((item) => {
    const selected = isSelected(item, currentPath);
    return (
      <li key={item.id}>
        <a
          aria-current={selected ? "page" : undefined}
          className="flex min-h-9 items-center gap-2 rounded-md px-3 py-1.5 text-sm text-foreground no-underline outline-none hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current=page]:bg-primary/10 aria-[current=page]:font-semibold pointer-coarse:min-h-11"
          data-slot="section-navigation-link"
          href={item.href}
          onClick={onClick ? (event) => onClick(event, item) : undefined}
        >
          {item.label}
        </a>
      </li>
    );
  });
}

export function SectionNavigation(
  {
    currentPath,
    groups,
    heading,
    items,
    label,
    loading = false,
    loadingLabel,
    narrowMode,
    onNavigate,
    surface = "muted",
    variant,
  }: SectionNavigationProps,
) {
  const mode = variant === "index" || variant === "menu" ? variant : narrowMode;
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [summaryText, setSummaryText] = useState("");
  const currentItem = [
    ...(items ?? []),
    ...(groups ?? []).flatMap((group) => group.items),
  ].find((item) => isSelected(item, currentPath));
  useEffect(() => {
    setSummaryText(labelRef.current?.textContent?.trim() ?? "");
  }, [currentPath]);
  useEffect(() => {
    const node = detailsRef.current;
    if (node === null) return;
    const sync = () => setMenuOpen(node.open);
    sync();
    node.addEventListener("toggle", sync);
    return () => node.removeEventListener("toggle", sync);
  }, [mode]);
  const menuNavigate: SectionNavigate = (event, item) => {
    const target = new URL(event.currentTarget.href, document.baseURI);
    const staysHere = target.origin === globalThis.location.origin &&
      target.pathname === globalThis.location.pathname &&
      target.search === globalThis.location.search;
    onNavigate?.(event, item);
    detailsRef.current?.removeAttribute("open");
    if (event.defaultPrevented) {
      summaryRef.current?.focus();
    } else if (staysHere) {
      globalThis.requestAnimationFrame(() => summaryRef.current?.focus());
    }
  };
  const links = (onClick?: SectionNavigate) => (
    <SectionLinks
      currentPath={currentPath}
      groups={groups}
      items={items}
      loading={loading}
      loadingLabel={loadingLabel}
      onClick={onClick}
    />
  );
  const Chevron = menuOpen ? ChevronUpIcon : ChevronDownIcon;
  return (
    <>
      <nav
        aria-label={label}
        className={cn(
          "w-(--layout-section-rail) min-w-(--layout-section-rail) border-e max-[1279px]:hidden [&_[data-slot=section-navigation-group]:first-of-type>[data-slot=section-navigation-heading]]:pt-0",
          surface === "page"
            ? "box-border bg-background dark:bg-card"
            : "box-content bg-muted",
        )}
        data-slot="section-navigation"
        data-variant={variant ?? "sidebar"}
      >
        <div className="px-4 py-8">
          {heading
            ? (
              <div className={cn(headingClass, "px-3 pt-0 pb-3")}>
                {heading}
              </div>
            )
            : null}
          {links(onNavigate)}
        </div>
      </nav>
      {mode === "index"
        ? (
          <nav
            aria-label={label}
            className="hidden w-full min-w-0 bg-muted px-4 pt-2 pb-4 max-[1279px]:block"
            data-slot="section-navigation-index"
          >
            {links(onNavigate)}
          </nav>
        )
        : (
          <details
            className="hidden max-[1279px]:block [&_[data-slot=section-navigation-group]:first-of-type>[data-slot=section-navigation-heading]]:pt-2"
            data-slot="section-navigation-menu"
            ref={detailsRef}
          >
            <summary
              aria-label={summaryText === ""
                ? label
                : `${label}, ${summaryText}`}
              className="mx-4 my-2 flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-sm border bg-background px-4 py-2.5 text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden"
              data-open={menuOpen ? "true" : "false"}
              data-slot="section-navigation-summary"
              ref={summaryRef}
            >
              <span className="min-w-0 truncate font-semibold" ref={labelRef}>
                {currentItem?.label ?? label}
              </span>
              <Chevron
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </summary>
            <nav aria-label={label} className="px-4 pt-2 pb-4">
              {links(menuNavigate)}
            </nav>
          </details>
        )}
    </>
  );
}
