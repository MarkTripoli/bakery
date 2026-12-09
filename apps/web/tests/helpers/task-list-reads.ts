import type { Route } from "@playwright/test";

const VIEW_STATUSES: Readonly<Record<string, readonly string[]>> = {
  needs_you: ["draft", "waiting_input", "blocked", "failed"],
  working: ["queued", "active"],
  done: ["completed", "canceled"],
};

export function fulfillTasks(
  route: Route,
  items: readonly { status: string }[],
  nextCursor: string | null = null,
) {
  const view = new URL(route.request().url()).searchParams.get("view");
  const shown = view === null
    ? items
    : items.filter((item) => VIEW_STATUSES[view]?.includes(item.status));
  return route.fulfill({
    json: { items: shown, nextCursor: shown.length > 0 ? nextCursor : null },
  });
}
