import { useEffect, useState } from "react";

export const SHELL_BOTTOM_SELECTOR = ".bakery-app-shell__bottom";
const INSET = "--shell-bottom-inset";

export function shellBottomOf(document: Document): HTMLElement | null {
  return document.querySelector<HTMLElement>(SHELL_BOTTOM_SELECTOR);
}

export function measureShellBottom(bar: HTMLElement | null): number {
  return bar === null ? 0 : bar.getBoundingClientRect().height;
}

export function useShellBottomInset() {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (host === null) return;
    const bar = shellBottomOf(host.ownerDocument);
    if (bar === null) return;
    const measure = () =>
      host.style.setProperty(INSET, `${measureShellBottom(bar)}px`);
    measure();
    let pending = 0;
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(measure);
    });
    sizes.observe(bar);
    return () => {
      cancelAnimationFrame(pending);
      sizes.disconnect();
      host.style.removeProperty(INSET);
    };
  }, [host]);
  return setHost;
}
