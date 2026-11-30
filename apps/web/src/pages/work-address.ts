import { isUuid } from "@bakery/contracts/contracts";

export const WORK_STATUSES = [
  "draft",
  "queued",
  "active",
  "waiting_input",
  "blocked",
  "completed",
  "failed",
  "canceled",
] as const;

export type WorkStatus = (typeof WORK_STATUSES)[number];

export type WorkSearch = {
  readonly q?: string;
  readonly status?: WorkStatus;
  readonly repository?: string;
  readonly pages?: readonly string[];
};

const MAX_TERM = 200;

export function workSearch(search: Record<string, unknown>): WorkSearch {
  const { q, status, repository, pages } = search;
  const cursors = Array.isArray(pages)
    ? pages.filter((cursor): cursor is string =>
      typeof cursor === "string" && cursor !== ""
    )
    : [];
  return {
    ...(typeof q === "string" && q !== "" ? { q: q.slice(0, MAX_TERM) } : {}),
    ...(WORK_STATUSES.some((known) => known === status)
      ? { status: status as WorkStatus }
      : {}),
    ...(typeof repository === "string" && isUuid(repository)
      ? { repository }
      : {}),
    ...(cursors.length > 0 ? { pages: cursors } : {}),
  };
}

export function leavesAddress(search: Record<string, unknown>): boolean {
  const kept = workSearch(search);
  return (["q", "status", "repository", "pages"] as const).some((key) =>
    search[key] !== undefined &&
    JSON.stringify(search[key]) !== JSON.stringify(kept[key])
  );
}
