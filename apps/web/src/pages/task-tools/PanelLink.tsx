import type { AnchorHTMLAttributes, ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ExternalLinkIcon } from "lucide-react";
import { openInViewer } from "../file-viewer/open-in-viewer.ts";
import { IN_NEW_TAB, OpensInNewTab } from "./elsewhere.tsx";
import { type PanelItem, useOpenInPanel } from "./panel-item.ts";

export const INLINE_LINK_CLASS =
  "rounded-sm font-medium text-brand underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

export const SENTENCE_LINK_CLASS =
  "rounded-sm font-normal text-link underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

export type PanelLinkProps =
  & Omit<
    AnchorHTMLAttributes<HTMLAnchorElement>,
    "href" | "onClick" | "target" | "rel" | "children"
  >
  & Readonly<{
    item: PanelItem;
    href: string;
    fallback?: "new-tab" | "navigate";
    children: ReactNode;
  }>;

export function PanelLink(
  { item, href, fallback = "navigate", children, ...anchor }: PanelLinkProps,
) {
  const openInPanel = useOpenInPanel();
  const navigate = useNavigate();
  if (openInPanel !== null) {
    return (
      <a
        {...anchor}
        href={href}
        data-opens="panel"
        onClick={(event) => openInViewer(event, () => openInPanel(item))}
      >
        {children}
      </a>
    );
  }
  if (fallback === "new-tab") {
    return (
      <a {...anchor} href={href} {...IN_NEW_TAB}>
        {children}
        <OpensInNewTab />
      </a>
    );
  }
  return (
    <a
      {...anchor}
      href={href}
      onClick={(event) => openInViewer(event, () => void navigate({ href }))}
    >
      {children}
    </a>
  );
}

export function NewTabLink(
  { children, ...anchor }:
    & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "target" | "rel">
    & Readonly<{ href: string; children: ReactNode }>,
) {
  return (
    <a {...anchor} target="_blank" rel="noopener noreferrer" data-opens="tab">
      {children}
      <ExternalLinkIcon aria-hidden="true" className="ml-0.5 inline size-3.5" />
      <OpensInNewTab />
    </a>
  );
}
