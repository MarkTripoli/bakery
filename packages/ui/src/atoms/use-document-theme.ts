import { type RefObject, useLayoutEffect, useState } from "react";
import type { ResolvedTheme } from "./theme.ts";

export function useDocumentTheme(
  element: RefObject<Element | null>,
): ResolvedTheme {
  const [theme, setTheme] = useState<ResolvedTheme>("light");
  useLayoutEffect(() => {
    const root = element.current;
    if (!root) return;
    const update = () =>
      setTheme(
        root.closest('[data-theme="dark"]') !== null ? "dark" : "light",
      );
    const observer = new MutationObserver(update);
    for (
      let ancestor: Element | null = root;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      observer.observe(ancestor, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    update();
    return () => observer.disconnect();
  }, [element]);
  return theme;
}
