import type { HTMLAttributes, ReactNode } from "react";

export function StackedRow(
  { title, status, linked = false, children, ...props }:
    & Omit<HTMLAttributes<HTMLElement>, "title">
    & Readonly<{
      title: ReactNode;
      status?: ReactNode;
      linked?: boolean;
      children?: ReactNode;
    }>,
) {
  return (
    <article
      {...props}
      data-linked={linked ? "true" : undefined}
      className="flex min-w-0 flex-col gap-1 border-b px-4 py-3 last:border-b-0"
    >
      <div className="flex min-w-0 items-center justify-between gap-3">
        <span className="min-w-0 truncate text-sm font-medium">{title}</span>
        {status}
      </div>
      {children}
    </article>
  );
}
