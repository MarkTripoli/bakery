import { useLayoutEffect } from "react";

const TOAST_STACK_SIZE = "--toast-stack-size";

function stackExtent(region: HTMLElement): number {
  const shown = Array.from(region.children)
    .map((toast) => toast.getBoundingClientRect())
    .filter((box) => box.height > 0);
  if (shown.length === 0) return 0;
  const top = Math.min(...shown.map((box) => box.top));
  const bottom = Math.max(...shown.map((box) => box.bottom));
  return Math.ceil(bottom - top);
}

export function useToastStackSize(region: HTMLElement | null): void {
  useLayoutEffect(() => {
    const host = region?.parentElement;
    if (!region || !host || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      host.style.setProperty(TOAST_STACK_SIZE, `${stackExtent(region)}px`);
    const sizes = new ResizeObserver(measure);
    const watchToasts = () => {
      sizes.disconnect();
      for (const toast of Array.from(region.children)) sizes.observe(toast);
      measure();
    };
    const toasts = new MutationObserver(watchToasts);
    toasts.observe(region, { childList: true });
    watchToasts();
    return () => {
      toasts.disconnect();
      sizes.disconnect();
      host.style.removeProperty(TOAST_STACK_SIZE);
    };
  }, [region]);
}
