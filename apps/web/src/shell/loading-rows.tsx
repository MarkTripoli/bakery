import { Skeleton } from "@/components/ui/skeleton";

export function LoadingRows(
  { label, rows = 2, ...hooks }: {
    readonly label: string;
    readonly rows?: number;
    readonly "data-testid"?: string;
  },
) {
  return (
    <div
      {...hooks}
      aria-busy="true"
      aria-label={label}
      className="flex flex-col gap-4"
      role="status"
    >
      {Array.from(
        { length: rows },
        (_, row) => <Skeleton key={row} className="h-11 w-full" />,
      )}
    </div>
  );
}
