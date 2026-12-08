import type { QueryClient } from "@tanstack/react-query";
import { ROUTE_PENDING_MS } from "../shell/page-skeleton-variant.ts";

const CHECK_EVERY_MS = 16;
const QUIET_CHECKS = 2;

type Navigation = {
  readonly latestLocation: { readonly pathname: string };
  readonly stores: {
    readonly resolvedLocation: {
      get: () => { readonly pathname: string } | undefined;
    };
  };
  startViewTransition: (commit: () => Promise<void>) => unknown;
};

function loaded(client: Pick<QueryClient, "isFetching">): Promise<void> {
  const deadline = Date.now() + ROUTE_PENDING_MS;
  return new Promise((resolve) => {
    let quiet = 0;
    const check = () => {
      quiet = client.isFetching() === 0 ? quiet + 1 : 0;
      if (quiet >= QUIET_CHECKS || Date.now() >= deadline) resolve();
      else setTimeout(check, CHECK_EVERY_MS);
    };
    setTimeout(check, CHECK_EVERY_MS);
  });
}

export function holdPageUntilLoaded(
  router: Navigation,
  client: Pick<QueryClient, "isFetching">,
  page: Partial<Pick<Document, "startViewTransition">> = document,
): void {
  router.startViewTransition = (commit) => {
    const from = router.stores.resolvedLocation.get()?.pathname;
    if (
      page.startViewTransition === undefined || from === undefined ||
      from === router.latestLocation.pathname
    ) return commit();
    return new Promise<void>((resolve, reject) => {
      page.startViewTransition!.call(page, async () => {
        await commit().then(resolve, reject);
        await loaded(client);
      });
    });
  };
}
