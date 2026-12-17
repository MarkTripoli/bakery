import type { AnchorHTMLAttributes, ReactNode, Ref } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type AppLinkVariant =
  | "internal"
  | "external"
  | "quiet"
  | "button"
  | "primaryButton"
  | "primaryIcon"
  | "icon"
  | "back"
  | "sentence";

export type AppLinkProps =
  & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "style">
  & {
    readonly children: ReactNode;
    readonly newTabHint?: "shown" | "spoken";
    readonly ref?: Ref<HTMLAnchorElement>;
    readonly variant?: AppLinkVariant;
  };

const TEXT_LINK =
  "rounded-sm font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

const VARIANT_CLASS: Record<AppLinkVariant, string> = {
  internal: TEXT_LINK,
  external: TEXT_LINK,
  sentence: cn(TEXT_LINK, "font-normal"),
  quiet:
    "rounded-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50",
  back: cn(
    buttonVariants({ variant: "ghost", size: "sm" }),
    "-ms-2 self-start text-muted-foreground pointer-coarse:h-11",
  ),
  button: cn(
    buttonVariants({ variant: "outline" }),
    "pointer-coarse:h-11",
  ),
  primaryButton: cn(buttonVariants(), "pointer-coarse:h-11"),
  primaryIcon: cn(buttonVariants({ size: "icon" }), "size-11"),
  icon: cn(
    buttonVariants({ variant: "ghost", size: "icon" }),
    "pointer-coarse:size-11",
  ),
};

const NEW_TAB_HINT = " (opens in a new tab)";

export function AppLink(
  {
    children,
    rel,
    target,
    variant = "internal",
    newTabHint = "shown",
    ...props
  }: AppLinkProps,
) {
  const external = variant === "external";
  const spoken = external && newTabHint === "spoken";
  return (
    <a
      rel={rel ?? (external ? "noreferrer" : undefined)}
      target={target ?? (external ? "_blank" : undefined)}
      {...props}
      className={VARIANT_CLASS[variant]}
      data-new-tab={spoken ? newTabHint : undefined}
      data-ui-component="link"
      data-variant={variant}
    >
      {children}
      {external && !spoken ? NEW_TAB_HINT : null}
      {spoken ? <span className="sr-only">{NEW_TAB_HINT}</span> : null}
    </a>
  );
}
