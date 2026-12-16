import type { ReactNode } from "react";

export function RowList(
  { label, children }: Readonly<{ label: string; children: ReactNode }>,
) {
  return (
    <ul
      aria-label={label}
      className="flex min-w-0 flex-col divide-y"
      data-slot="row-list"
    >
      {children}
    </ul>
  );
}

export function RowItem(
  { title, children, "data-testid": testId, "aria-describedby": describedBy }:
    Readonly<{
      title: ReactNode;
      children?: ReactNode;
      "data-testid"?: string;
      "aria-describedby"?: string;
    }>,
) {
  return (
    <li
      aria-describedby={describedBy}
      className="flex min-w-0 flex-col gap-2 py-3 text-sm first:pt-0 last:pb-0"
      data-slot="row-item"
      data-testid={testId}
    >
      <div className="min-w-0 font-medium break-words">{title}</div>
      {children}
    </li>
  );
}
