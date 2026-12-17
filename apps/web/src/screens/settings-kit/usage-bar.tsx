import { cn } from "@/lib/utils";

export function UsageBar(
  { label, value, limit, valueText, state, marks = [], ...props }:
    & Readonly<{
      label: string;
      value: number;
      limit: number;
      valueText: string;
      state: "ok" | "warning" | "paused";
      marks?: readonly number[];
    }>
    & Readonly<{ "data-testid"?: string }>,
) {
  const share = limit > 0 ? Math.min(Math.max(value / limit, 0), 1) : 0;
  return (
    <div
      {...props}
      aria-label={label}
      aria-valuemax={limit}
      aria-valuemin={0}
      aria-valuenow={Math.min(Math.max(value, 0), limit)}
      aria-valuetext={valueText}
      data-slot="usage-bar"
      data-state={state}
      role="meter"
      className="relative h-2 w-full rounded-full bg-muted"
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          state === "ok"
            ? "bg-primary"
            : state === "warning"
            ? "bg-warning"
            : "bg-destructive",
        )}
        style={{ inlineSize: `${share * 100}%` }}
      />
      {marks.map((at) => (
        <span
          aria-hidden="true"
          className="absolute -inset-y-1 w-px bg-border"
          key={at}
          style={{ insetInlineStart: `${at * 100}%` }}
        />
      ))}
    </div>
  );
}
