import type { ReactNode } from "react";

export function ListSection(
  { actions, children, description, title, "data-testid": testId }: {
    readonly actions?: ReactNode;
    readonly children: ReactNode;
    readonly description?: string;
    readonly title: string;
    readonly "data-testid": string;
  },
) {
  return (
    <section className="flex flex-col gap-3" data-testid={testId}>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-base font-medium text-foreground">{title}</h2>
          {description
            ? <p className="text-sm text-muted-foreground">{description}</p>
            : null}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}
