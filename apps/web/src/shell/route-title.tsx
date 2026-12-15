import type { AnyRouter } from "@tanstack/react-router";
import { VisuallyHidden } from "@bakery/ui";
import { useEffect, useState } from "react";
import {
  PRODUCT_NAME,
  readPageTitle,
  titleWatchTargets,
} from "./page-title.ts";

export function RouteTitle(
  { router }: Readonly<{ router: Pick<AnyRouter, "subscribe"> }>,
) {
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    let frame = 0;
    let announcePending = false;
    const contentRoot = document.getElementById("root") ?? document.body;
    const observer = new MutationObserver(() => schedule());

    function watch() {
      observer.disconnect();
      const targets = titleWatchTargets(contentRoot);
      observer.observe(contentRoot, { childList: true });
      for (const target of targets) {
        observer.observe(target, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      }
    }

    function apply() {
      frame = 0;
      watch();
      const next = readPageTitle(document);
      if (document.title !== next.title) document.title = next.title;
      if (announcePending && next.settled) {
        announcePending = false;
        setAnnouncement(next.title);
      }
    }

    function schedule() {
      if (frame === 0) frame = requestAnimationFrame(apply);
    }

    const unsubscribe = router.subscribe("onResolved", (event) => {
      if (event.pathChanged) announcePending = true;
      schedule();
    });
    apply();
    return () => {
      unsubscribe();
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
      document.title = PRODUCT_NAME;
    };
  }, [router]);

  return (
    <VisuallyHidden
      aria-atomic="true"
      aria-live="polite"
      as="div"
      data-testid="route-announcer"
    >
      {announcement}
    </VisuallyHidden>
  );
}
