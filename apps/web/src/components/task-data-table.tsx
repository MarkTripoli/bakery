import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type DataTableColumn<Row> = {
  cell: (row: Row) => ReactNode;
  header: ReactNode;
  id: string;
  className?: string;
  align?: "start" | "end";
  nowrap?: boolean;
  rowHeader?: boolean;
};

export type DataTableProps<Row> = {
  caption: string;
  columns: DataTableColumn<Row>[];
  headingsHidden?: boolean;
  emptyMessage?: ReactNode;
  getRowKey: (row: Row) => string;
  getRowAttributes?: (row: Row) => Record<`data-${string}`, string>;
  rows: Row[];
  inset?: "none" | "page";
  onSelectRow?: (row: Row) => void;
  selectedRowKey?: string | null;
};

export function DataTable<Row>(
  {
    caption,
    headingsHidden = false,
    columns,
    emptyMessage = "No results.",
    getRowAttributes,
    getRowKey,
    rows,
    inset = "none",
    onSelectRow,
    selectedRowKey = null,
  }: DataTableProps<Row>,
) {
  return (
    <div
      aria-label={caption}
      className={cn(
        "w-full overflow-x-auto rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        inset === "page" && "px-8",
      )}
      data-headings={headingsHidden ? "hidden" : undefined}
      data-state="ready"
      data-ui-component="dataTable"
      data-variant="ruled"
      tabIndex={0}
    >
      <table className="w-full table-fixed border-collapse text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className={headingsHidden ? "sr-only" : undefined}>
          <tr className="border-b border-border">
            {columns.map((column) => (
              <th
                className={cn(
                  "h-9 px-3 text-xs font-medium text-foreground/70",
                  column.align === "end" ? "text-end" : "text-start",
                  column.className,
                )}
                data-align={column.align}
                key={column.id}
                scope="col"
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length
            ? rows.map((row) => (
              <tr
                className="border-b border-border data-[selected=true]:bg-muted"
                key={getRowKey(row)}
                {...getRowAttributes?.(row)}
                data-selected={selectedRowKey === getRowKey(row)
                  ? "true"
                  : getRowAttributes?.(row)["data-selected"]}
              >
                {columns.map((column, index) => {
                  const Cell = column.rowHeader ? "th" : "td";
                  return (
                    <Cell
                      className={cn(
                        "px-3 py-2 align-top text-start font-normal",
                        column.align === "end" && "text-end",
                        column.nowrap && "whitespace-nowrap",
                      )}
                      data-align={column.align}
                      data-nowrap={column.nowrap || undefined}
                      key={column.id}
                      scope={column.rowHeader ? "row" : undefined}
                    >
                      {index === 0 && onSelectRow
                        ? (
                          <Button
                            aria-pressed={selectedRowKey === getRowKey(row)}
                            className="h-auto w-full justify-start p-0 font-normal hover:bg-transparent"
                            onClick={() => onSelectRow(row)}
                            type="button"
                            variant="ghost"
                          >
                            {column.cell(row)}
                          </Button>
                        )
                        : column.cell(row)}
                    </Cell>
                  );
                })}
              </tr>
            ))
            : (
              <tr>
                <td className="px-3 py-2" colSpan={columns.length}>
                  {emptyMessage}
                </td>
              </tr>
            )}
        </tbody>
      </table>
    </div>
  );
}
