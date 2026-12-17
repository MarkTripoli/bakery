import type { MouseEvent, ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";

export type ActionLinkProps = {
  readonly href: string;
  readonly onActivate: () => void;
  readonly children: ReactNode;
  readonly appearance?: "link" | "button";
  readonly className?: string;
  readonly "aria-label"?: string;
  readonly "data-passkey-opener"?: string;
};

function plainClick(event: MouseEvent<HTMLAnchorElement>) {
  return !(
    event.defaultPrevented || event.button !== 0 || event.metaKey ||
    event.ctrlKey || event.shiftKey || event.altKey
  );
}

export function ActionLink(
  { href, onActivate, children, appearance = "link", className, ...rest }:
    ActionLinkProps,
) {
  const activate = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    onActivate();
  };
  return appearance === "button"
    ? (
      <a
        {...rest}
        className={buttonVariants({
          variant: "outline",
          className: "no-underline pointer-coarse:h-11",
        })}
        href={href}
        onClick={activate}
      >
        {children}
      </a>
    )
    : (
      <InlineLink
        {...rest}
        className={className}
        href={href}
        onClick={activate}
      >
        {children}
      </InlineLink>
    );
}
