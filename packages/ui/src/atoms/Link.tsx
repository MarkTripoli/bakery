import type { AnchorHTMLAttributes, ReactNode } from "react";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "../controls.css";
import { VisuallyHidden } from "./VisuallyHidden.tsx";

export type LinkProps =
  & SemanticNativeProps<AnchorHTMLAttributes<HTMLAnchorElement>>
  & {
    children: ReactNode;
    state?: "default" | "hover" | "focus" | "visited";
    /**
     * `button` / `primaryButton` give navigation a secondary or primary
     * button frame (Paper E-0 "Open session", "New task"); `primaryIcon` is
     * the 44px square phone action (E8-0 "+") and needs an `aria-label`.
     */
    variant?:
      | "internal"
      | "external"
      | "quiet"
      | "button"
      | "primaryButton"
      | "primaryIcon"
      | "icon"
      | "back"
      /**
       * `sentence` is a link that sits inside a sentence: it takes the
       * sentence's line height and wraps like any other word instead of
       * occupying a block of its own (#475 design review).
       */
      | "sentence";
    newTabHint?: "shown" | "spoken";
  };

const NEW_TAB_HINT = " (opens in a new tab)";

export function Link({
  children,
  rel,
  target,
  state = "default",
  variant = "internal",
  newTabHint = "shown",
  ...props
}: LinkProps) {
  const external = variant === "external";
  const spoken = external && newTabHint === "spoken";
  return (
    <a
      className={`ui-link ui-link--${variant}`}
      rel={rel ?? (variant === "external" ? "noreferrer" : undefined)}
      target={target ?? (variant === "external" ? "_blank" : undefined)}
      {...props}
      data-state={state}
      data-ui-component="link"
      data-variant={variant}
      data-new-tab={spoken ? newTabHint : undefined}
    >
      {children}
      {external && !spoken ? NEW_TAB_HINT : null}
      {spoken ? <VisuallyHidden>{NEW_TAB_HINT}</VisuallyHidden> : null}
    </a>
  );
}
