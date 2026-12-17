import type { ReactNode } from "react";

export function PageHero(
  { title, lead, actions, titleFocus = false }: {
    readonly title: ReactNode;
    readonly lead?: ReactNode;
    readonly actions?: ReactNode;
    readonly titleFocus?: boolean;
  },
) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 pt-2" data-slot="page-hero">
      <h1
        className="text-3xl leading-9 font-semibold tracking-tight text-foreground outline-none wrap-anywhere"
        tabIndex={titleFocus ? -1 : undefined}
      >
        {title}
      </h1>
      {lead
        ? (
          <p className="max-w-2xl text-lg leading-8 text-subtle">
            {lead}
          </p>
        )
        : null}
      {actions
        ? (
          <div
            className="mt-4 flex flex-wrap items-center gap-3"
            data-slot="page-hero-actions"
          >
            {actions}
          </div>
        )
        : null}
    </div>
  );
}
