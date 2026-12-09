import type { FolderOrder } from "../../api/client.ts";

export type FolderSortColumn = FolderOrder["sort"];

export const DEFAULT_ORDER: FolderOrder = { sort: "name", direction: "asc" };

const SORTS: readonly FolderSortColumn[] = ["name", "size", "modified"];

export function sortInAddress(value: unknown): FolderSortColumn | undefined {
  return SORTS.find((sort) => sort === value);
}

export function directionInAddress(
  value: unknown,
): FolderOrder["direction"] | undefined {
  return value === "asc" || value === "desc" ? value : undefined;
}

export function orderOf(
  search: { readonly sort?: unknown; readonly dir?: unknown },
): FolderOrder {
  return {
    sort: sortInAddress(search.sort) ?? DEFAULT_ORDER.sort,
    direction: directionInAddress(search.dir) ?? DEFAULT_ORDER.direction,
  };
}

export function nextOrder(
  current: FolderOrder,
  column: FolderSortColumn,
): FolderOrder {
  if (current.sort === column) {
    return {
      sort: column,
      direction: current.direction === "asc" ? "desc" : "asc",
    };
  }
  return { sort: column, direction: column === "name" ? "asc" : "desc" };
}

export function orderInAddress(
  order: FolderOrder,
): { sort?: FolderSortColumn; dir?: FolderOrder["direction"] } {
  const plain = order.sort === DEFAULT_ORDER.sort &&
    order.direction === DEFAULT_ORDER.direction;
  return plain ? {} : { sort: order.sort, dir: order.direction };
}

export function orderChoice(order: FolderOrder): string {
  return `${order.sort}:${order.direction}`;
}

export function orderFromChoice(choice: string): FolderOrder {
  const [sort, direction] = choice.split(":");
  return orderOf({ sort, dir: direction });
}

export const ORDER_CHOICES: readonly FolderOrder[] = [
  { sort: "name", direction: "asc" },
  { sort: "name", direction: "desc" },
  { sort: "modified", direction: "desc" },
  { sort: "modified", direction: "asc" },
  { sort: "size", direction: "desc" },
  { sort: "size", direction: "asc" },
];
