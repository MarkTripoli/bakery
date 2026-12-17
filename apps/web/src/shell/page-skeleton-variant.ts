export type PageSkeletonVariant = "table" | "detail" | "settings" | "task";

export const ROUTE_PENDING_MS = 200;

const SETTINGS_AREAS = /^\/(settings|organization|installation|account)(\/|$)/;
const TASK_PAGE = /^\/tasks\/(?!new(\/|$))[^/]+(\/|$)/;
const LIST_SEGMENTS = new Set(["new", "link", "add", "settings", "batches"]);
const DETAIL_AREAS = new Set([
  "issues",
  "machines",
  "library",
  "files",
  "projects",
]);

export function pageSkeletonVariantFor(pathname: string): PageSkeletonVariant {
  if (SETTINGS_AREAS.test(pathname)) return "settings";
  if (TASK_PAGE.test(pathname)) return "task";
  const [area, ...rest] = pathname.split("/").filter(Boolean);
  if (area === undefined || !DETAIL_AREAS.has(area) || rest.length === 0) {
    return "table";
  }
  const deeper = area === "library" ? rest.slice(1) : rest;
  const [first] = deeper;
  if (first === undefined || LIST_SEGMENTS.has(first)) return "table";
  return "detail";
}
