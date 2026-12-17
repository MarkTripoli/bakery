import type { ReactNode } from "react";
import { cn } from "cn";
import { Delta } from "@/components/ui/panel";

export function EntityList(
  { children, label }: { readonly children: ReactNode; readonly label: string },
) {
  return (
    <ul aria-label={label} className="flex flex-col" data-slot="entity-list">
      {children}
    </ul>
  );
}

export function EntityRow(
  { lead, title, tag, description, status, meta, action }: {
    readonly lead?: ReactNode;
    readonly title: ReactNode;
    readonly tag?: ReactNode;
    readonly description?: ReactNode;
    readonly status?: ReactNode;
    readonly meta?: readonly ReactNode[];
    readonly action?: ReactNode;
  },
) {
  return (
    <li
      className="flex gap-4 border-b border-line px-5 pt-4.5 pb-5 last:border-b-0 max-md:flex-wrap"
      data-slot="entity-row"
    >
      {lead ? <div className="pt-1">{lead}</div> : null}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-base font-medium wrap-anywhere">{title}</span>
          {tag}
        </div>
        {description
          ? (
            <p className="mt-1 max-w-prose text-sm text-subtle">
              {description}
            </p>
          )
          : null}
      </div>
      {status || meta
        ? (
          <div className="w-46 shrink-0 pt-1 text-sm text-subtle max-md:order-last max-md:w-full max-md:pt-0">
            {status ? <div className="text-sm">{status}</div> : null}
            {meta
              ? (
                <div className="mt-2 flex flex-col gap-1.5 max-md:flex-row max-md:flex-wrap max-md:gap-x-4">
                  {meta.map((item, index) => <span key={index}>{item}</span>)}
                </div>
              )
              : null}
          </div>
        )
        : null}
      {action ? <div className="pt-1">{action}</div> : null}
    </li>
  );
}

export function RailRow(
  { lead, children, value, className }: {
    readonly lead?: ReactNode;
    readonly children: ReactNode;
    readonly value?: ReactNode;
    readonly className?: string;
  },
) {
  return (
    <li
      className={cn(
        "flex min-h-10 items-center gap-3.5 py-1.5 text-sm",
        className,
      )}
      data-slot="rail-row"
    >
      {lead
        ? (
          <span
            aria-hidden
            className="grid w-6 shrink-0 place-items-center text-subtle [&_svg]:size-4.5"
          >
            {lead}
          </span>
        )
        : null}
      <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
      {value ? <span className="shrink-0 text-subtle">{value}</span> : null}
    </li>
  );
}

export function StatRow(
  { icon, label, value, delta }: {
    readonly icon?: ReactNode;
    readonly label: string;
    readonly value: ReactNode;
    readonly delta?: {
      readonly direction: "up" | "down";
      readonly text: string;
    };
  },
) {
  return (
    <li className="flex min-h-14 items-center gap-3.5" data-slot="stat-row">
      {icon
        ? (
          <span
            aria-hidden
            className="grid size-10 place-items-center rounded-full border text-subtle [&_svg]:size-4.5"
          >
            {icon}
          </span>
        )
        : null}
      <span className="flex-1 text-sm font-medium">{label}</span>
      <span className="text-2xl font-light tracking-tight">{value}</span>
      <span className="w-18 text-right text-sm">
        {delta ? <Delta direction={delta.direction}>{delta.text}</Delta> : null}
      </span>
    </li>
  );
}

export type MiniStat = {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
};

export function MiniStats({ items }: { readonly items: readonly MiniStat[] }) {
  return (
    <div
      className="grid grid-cols-2 gap-y-5 md:auto-cols-fr md:grid-flow-col"
      data-slot="mini-stats"
    >
      {items.map((item, index) => (
        <div
          className={cn(
            "border-line",
            index % 2 === 1 && "max-md:border-l max-md:pl-4",
            index > 0 && "md:border-l md:pl-4",
          )}
          key={item.label}
        >
          <div className="text-xs tracking-wide text-subtle">{item.label}</div>
          <div className="mt-2.5 text-3xl font-light tracking-tight">
            {item.value}
          </div>
          <div className="mt-1.5 min-h-4.5 text-xs text-subtle">
            {item.note}
          </div>
        </div>
      ))}
    </div>
  );
}
