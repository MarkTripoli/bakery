import type { ReactNode } from "react";
import { cn } from "cn";

export const PANEL_SURFACE =
  "frost-card rounded-lg border bg-card text-card-foreground shadow-(--shadcn-panel-shadow) reduced-transparency:bg-solid reduced-transparency:bg-none reduced-transparency:backdrop-filter-none";

export type Tone = "neutral" | "success" | "warning" | "danger" | "info";

export function Panel(
  { children, className, label }: {
    readonly children: ReactNode;
    readonly className?: string;
    readonly label?: string;
  },
) {
  return (
    <section
      aria-label={label}
      className={cn(
        PANEL_SURFACE,
        className,
      )}
      data-slot="panel"
    >
      {children}
    </section>
  );
}

export function PanelHead(
  { title, action, divided = false }: {
    readonly title: ReactNode;
    readonly action?: ReactNode;
    readonly divided?: boolean;
  },
) {
  return (
    <div
      className={cn(
        "flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3",
        divided && "border-b border-line",
      )}
      data-slot="panel-head"
    >
      <h3 className="text-base font-medium">{title}</h3>
      {action ? <div className="ml-auto">{action}</div> : null}
    </div>
  );
}

export function StatCard(
  { label, value, icon, children }: {
    readonly label: string;
    readonly value: ReactNode;
    readonly icon?: ReactNode;
    readonly children?: ReactNode;
  },
) {
  return (
    <Panel className="relative px-5 pt-4 pb-4.5">
      <div data-slot="stat-card">
        <div className="text-xs tracking-wide text-subtle">{label}</div>
        <div className="mt-3 text-3xl font-light tracking-tight">{value}</div>
        {children
          ? (
            <div className="mt-3.5 flex min-h-4.5 flex-wrap items-center gap-2 text-xs text-subtle">
              {children}
            </div>
          )
          : null}
        {icon
          ? (
            <div
              aria-hidden
              className="absolute top-10 right-5 text-faint [&_svg]:size-6"
            >
              {icon}
            </div>
          )
          : null}
      </div>
    </Panel>
  );
}

export function Delta(
  { direction, children }: {
    readonly direction: "up" | "down";
    readonly children: ReactNode;
  },
) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5",
        direction === "up" ? "text-success" : "text-danger",
      )}
      data-slot="delta"
    >
      <span aria-hidden>{direction === "up" ? "↑" : "↓"}</span>
      {children}
    </span>
  );
}

export function Meter(
  { value, label, tone = "neutral" }: {
    readonly value: number;
    readonly label: string;
    readonly tone?: Tone;
  },
) {
  const percent = Math.min(100, Math.max(0, value));
  const fill = {
    neutral: "bg-foreground/70",
    success: "bg-success",
    warning: "bg-orange",
    danger: "bg-danger",
    info: "bg-subtle",
  }[tone];
  return (
    <div
      aria-label={label}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={percent}
      className="h-1.25 w-full overflow-hidden rounded-full bg-track"
      data-slot="meter"
      role="progressbar"
    >
      <div
        className={cn("h-full rounded-full", fill)}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

export function Ring(
  { value, caption, label }: {
    readonly value: number;
    readonly caption: string;
    readonly label: string;
  },
) {
  const size = 156;
  const stroke = 17;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const percent = Math.min(100, Math.max(0, value));
  return (
    <div
      aria-label={label}
      className="relative grid size-39 place-items-center"
      data-slot="ring"
      role="img"
    >
      <svg
        aria-hidden
        className="absolute inset-0 size-full -rotate-90"
        viewBox={`0 0 ${size} ${size}`}
      >
        <circle
          className="stroke-track"
          cx={size / 2}
          cy={size / 2}
          fill="none"
          r={radius}
          strokeWidth={stroke}
        />
        <circle
          className="stroke-foreground/80"
          cx={size / 2}
          cy={size / 2}
          fill="none"
          r={radius}
          strokeDasharray={`${
            (circumference * percent) / 100
          } ${circumference}`}
          strokeLinecap="round"
          strokeWidth={stroke}
        />
      </svg>
      <div aria-hidden className="text-center">
        <div className="text-3xl font-light tracking-tight">{percent}</div>
        <div className="mt-1 text-xs font-medium">{caption}</div>
      </div>
    </div>
  );
}

export function Tag(
  { children, tone = "neutral" }: {
    readonly children: ReactNode;
    readonly tone?: Tone;
  },
) {
  const tones = {
    neutral: "bg-raised text-subtle ring-border",
    info: "bg-raised text-subtle ring-border",
    success: "text-success ring-success/35",
    warning: "bg-orange-soft text-orange ring-transparent",
    danger: "bg-danger-soft text-danger ring-transparent",
  }[tone];
  return (
    <span
      className={cn(
        "inline-flex min-h-6 items-center rounded-sm px-2 text-xs ring-1 ring-inset",
        tones,
      )}
      data-slot="tag"
    >
      {children}
    </span>
  );
}

export function StatusDot(
  { children, tone = "neutral" }: {
    readonly children: ReactNode;
    readonly tone?: Tone;
  },
) {
  const color = {
    neutral: "text-faint",
    info: "text-info",
    success: "text-success",
    warning: "text-orange",
    danger: "text-danger",
  }[tone];
  return (
    <span
      className="inline-flex items-center gap-2.5"
      data-slot="status-dot"
      data-tone={tone}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full bg-current", color)}
      />
      {children}
    </span>
  );
}
