import { useEffect, useRef } from "react";
import { useRouter } from "@tanstack/react-router";

const storeKeyOf = (entryKey: string) => `work-scroll:${entryKey}`;

const historyKeyOf = (location: { state?: unknown } | undefined) =>
  (location?.state as { __TSR_key?: string } | undefined)?.__TSR_key;

export function useKeptScroll(entryKey: string | undefined, ready: boolean) {
  const router = useRouter();
  const current = useRef(entryKey);
  current.current = entryKey;
  const wanted = useRef<{ key: string | undefined; y: number } | null>(null);
  if (wanted.current === null || wanted.current.key !== entryKey) {
    wanted.current = {
      key: entryKey,
      y: entryKey === undefined
        ? 0
        : Number(globalThis.sessionStorage.getItem(storeKeyOf(entryKey))) || 0,
    };
  }
  useEffect(() => {
    const keep = (key: string | undefined) => {
      if (key !== undefined) {
        globalThis.sessionStorage.setItem(
          storeKeyOf(key),
          String(globalThis.scrollY),
        );
      }
    };
    const unsubscribe = router.subscribe("onBeforeNavigate", (event) => {
      const from = historyKeyOf(event.fromLocation);
      if (from !== historyKeyOf(event.toLocation)) keep(from);
    });
    const leaving = () => keep(current.current);
    globalThis.addEventListener("pagehide", leaving);
    return () => {
      unsubscribe();
      globalThis.removeEventListener("pagehide", leaving);
    };
  }, [router]);
  const restored = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!ready || entryKey === undefined || restored.current === entryKey) {
      return;
    }
    restored.current = entryKey;
    const y = wanted.current?.y ?? 0;
    if (y > 0) {
      globalThis.requestAnimationFrame(() =>
        globalThis.requestAnimationFrame(() => globalThis.scrollTo(0, y))
      );
    }
  }, [ready, entryKey]);
}
