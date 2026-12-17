import type { MouseEvent, ReactNode } from "react";

export type NavItem = {
  readonly id: string;
  readonly label: ReactNode;
  readonly href: string;
  readonly matchPath?: string;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
  readonly disabledHint?: ReactNode;
  readonly badge?: ReactNode;
  readonly badgeLabel?: string;
  readonly group?: string;
};

export type NavVariant = "labelled" | "compact" | "drawer";

export type ShellNavigate = (
  event: MouseEvent<HTMLAnchorElement>,
  item: { readonly href: string },
) => void;

export function isNavItemSelected(href: string, currentPath: string): boolean {
  return currentPath === href ||
    (href !== "/" && currentPath.startsWith(`${href}/`));
}

export function navItemSelected(
  item: NavItem,
  currentPath: string,
  selectedId: string | undefined,
): boolean {
  return selectedId === undefined
    ? isNavItemSelected(item.matchPath ?? item.href, currentPath)
    : item.id === selectedId;
}
