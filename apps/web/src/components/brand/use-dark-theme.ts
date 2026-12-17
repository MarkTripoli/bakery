import { type RefObject, useLayoutEffect, useState } from "react";

export function useDarkTheme(element: RefObject<Element | null>): boolean {
  const [dark, setDark] = useState(false);
  useLayoutEffect(() => {
    const root = element.current;
    if (!root) return;
    const update = () => setDark(root.closest('[data-theme="dark"]') !== null);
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
  return dark;
}

export function useHeldArt(source: string) {
  useLayoutEffect(() => {
    const image = new Image();
    image.src = source;
  }, [source]);
}
