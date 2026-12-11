import * as UI from "@bakery/ui";

export function LoadingRows(
  { label, rows = 2, ...hooks }: {
    readonly label: string;
    readonly rows?: number;
    readonly "data-testid"?: string;
  },
) {
  return (
    <UI.Stack
      {...hooks}
      aria-busy="true"
      aria-label={label}
      gap="standard"
      role="status"
    >
      {Array.from(
        { length: rows },
        (_, row) => <UI.Skeleton key={row} shape="row" />,
      )}
    </UI.Stack>
  );
}
