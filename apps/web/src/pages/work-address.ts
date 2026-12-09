export const WORK_VIEWS = ["needs_you", "working", "done"] as const;

export type WorkView = (typeof WORK_VIEWS)[number];

export type WorkSearch = {
  readonly q?: string;
  readonly view?: WorkView;
  readonly mine?: true;
};

const MAX_TERM = 200;

export const LEGACY_KEYS = ["status", "repository", "pages"] as const;

export function workSearch(search: Record<string, unknown>): WorkSearch {
  const { q, view, mine } = search;
  return {
    ...(typeof q === "string" && q !== "" ? { q: q.slice(0, MAX_TERM) } : {}),
    ...(WORK_VIEWS.some((known) => known === view)
      ? { view: view as WorkView }
      : {}),
    ...(mine === true ? { mine } : {}),
  };
}

export function leavesAddress(search: Record<string, unknown>): boolean {
  const kept = workSearch(search);
  return LEGACY_KEYS.some((key) => search[key] !== undefined) ||
    (["q", "view", "mine"] as const).some((key) =>
      search[key] !== undefined &&
      JSON.stringify(search[key]) !== JSON.stringify(kept[key])
    );
}
