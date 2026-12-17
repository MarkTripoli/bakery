import type { HTMLAttributes } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function SkeletonRows(
  { rows, label, className, ...props }:
    & HTMLAttributes<HTMLDivElement>
    & Readonly<{ rows: number; label?: string }>,
) {
  return (
    <div
      {...props}
      aria-busy="true"
      aria-label={label}
      className={cn("flex flex-col gap-2", className)}
    >
      {Array.from(
        { length: rows },
        (_, row) => (
          <Skeleton
            className="h-9 w-full motion-reduce:animate-none"
            key={row}
          />
        ),
      )}
    </div>
  );
}
