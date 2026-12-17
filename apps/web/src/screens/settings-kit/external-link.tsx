import type { ReactNode } from "react";
import { InlineLink } from "@/components/ui/inline-link";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function ExternalLink(
  { href, children, newTabHint = "spoken", className }: Readonly<{
    href: string;
    children: ReactNode;
    newTabHint?: "shown" | "spoken";
    className?: string;
  }>,
) {
  const { translate } = useI18n();
  return (
    <InlineLink
      className={className}
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
      <span
        className={newTabHint === "shown"
          ? "ml-1 font-normal text-muted-foreground"
          : "sr-only"}
      >
        {" "}
        {translate("core.reference.opensNewTab")}
      </span>
    </InlineLink>
  );
}
