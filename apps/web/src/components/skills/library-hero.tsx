import type { ReactNode } from "react";
import { PageHero } from "@/components/ui/page-hero";

export function LibraryHero(
  { title, lead, details, actions, muted = false }: Readonly<{
    title: ReactNode;
    lead?: ReactNode;
    details?: ReactNode;
    actions?: ReactNode;
    muted?: boolean;
  }>,
) {
  const textLead = typeof lead === "string" ? lead : undefined;
  const richLead = typeof lead === "string" ? undefined : lead;
  return (
    <header className="flex min-w-0 flex-col" data-slot="library-hero">
      <PageHero
        lead={textLead}
        title={muted ? <span className="text-subtle">{title}</span> : title}
      />
      {richLead || details
        ? (
          <div className="mt-2 flex max-w-2xl min-w-0 flex-col gap-2 text-base text-subtle wrap-anywhere">
            {richLead}
            {details}
          </div>
        )
        : null}
      {actions
        ? (
          <div
            className="mt-5 flex flex-wrap items-center gap-3"
            data-slot="page-hero-actions"
          >
            {actions}
          </div>
        )
        : null}
    </header>
  );
}
