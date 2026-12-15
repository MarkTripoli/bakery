import type { AnchorHTMLAttributes, Ref } from "react";
import { cn } from "cn";

export function InlineLink(
  { className, ref, ...anchor }:
    & AnchorHTMLAttributes<HTMLAnchorElement>
    & { readonly ref?: Ref<HTMLAnchorElement> },
) {
  return (
    <a
      ref={ref}
      className={cn(
        "rounded-sm font-medium text-primary underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
      {...anchor}
    />
  );
}
