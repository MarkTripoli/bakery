import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type SegmentedBarPart = Readonly<{
  id: string;
  label: string;
  value: number;
  tone: "first" | "second" | "third" | "fourth" | "unknown";
  detail: ReactNode;
}>;

const TONE_CLASSES = {
  first: "bg-foreground/90",
  second: "bg-foreground/75",
  third: "bg-foreground/60",
  fourth: "bg-foreground/50",
  unknown:
    "bg-[repeating-linear-gradient(135deg,var(--color-background)_0_3px,var(--color-foreground)_3px_5px)]",
} as const satisfies Record<SegmentedBarPart["tone"], string>;

export function SegmentedBar(
  { label, parts }: Readonly<{
    label: string;
    parts: readonly SegmentedBarPart[];
  }>,
) {
  const shown = parts.filter((part) => part.value > 0);
  return (
    <figure className="m-0 flex flex-col gap-2">
      <div
        aria-label={label}
        className="flex h-4 overflow-hidden rounded-sm border bg-muted"
        role="img"
      >
        {shown.map((part) => (
          <span
            className={cn(
              "min-w-0.5 basis-0 border-e border-background last:border-e-0",
              TONE_CLASSES[part.tone],
            )}
            data-tone={part.tone}
            key={part.id}
            style={{ flexGrow: part.value }}
          />
        ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
        {shown.map((part) => (
          <li className="flex items-baseline gap-1" key={part.id}>
            <span
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 self-center rounded-sm border",
                TONE_CLASSES[part.tone],
              )}
              data-tone={part.tone}
            />
            <span className="text-sm">{part.label}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {part.detail}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
