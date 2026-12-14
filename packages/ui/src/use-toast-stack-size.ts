import { useLayoutEffect } from "react";

export const TOAST_STACK_SIZE = "--toast-stack-size";

type Box = { top: number; bottom: number; height: number };
type Measured = { getBoundingClientRect(): Box };

export type ToastRegion<T extends Measured = Measured> = {
  readonly children: ArrayLike<T>;
};
export type ToastHost = {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): unknown;
  };
};
export type ToastObservers<R, T> = {
  ResizeObserver: new(callback: () => void) => {
    observe(target: T): void;
    disconnect(): void;
  };
  MutationObserver: new(callback: () => void) => {
    observe(target: R, options: { childList: true }): void;
    disconnect(): void;
  };
};

export function stackExtent(region: ToastRegion): number {
  const shown = Array.from(region.children)
    .map((toast) => toast.getBoundingClientRect())
    .filter((box) => box.height > 0);
  if (shown.length === 0) return 0;
  const top = Math.min(...shown.map((box) => box.top));
  const bottom = Math.max(...shown.map((box) => box.bottom));
  return Math.ceil(bottom - top);
}

export function watchToastStack<
  T extends Measured,
  R extends ToastRegion<T>,
>(
  region: R,
  host: ToastHost,
  observers: ToastObservers<R, T>,
): () => void {
  const measure = () =>
    host.style.setProperty(TOAST_STACK_SIZE, `${stackExtent(region)}px`);
  const sizes = new observers.ResizeObserver(measure);
  const watchToasts = () => {
    sizes.disconnect();
    for (const toast of Array.from(region.children)) sizes.observe(toast);
    measure();
  };
  const toasts = new observers.MutationObserver(watchToasts);
  toasts.observe(region, { childList: true });
  watchToasts();
  return () => {
    toasts.disconnect();
    sizes.disconnect();
    host.style.removeProperty(TOAST_STACK_SIZE);
  };
}

export function useToastStackSize(region: HTMLElement | null): void {
  useLayoutEffect(() => {
    const host = region?.parentElement;
    if (!region || !host || typeof ResizeObserver === "undefined") return;
    return watchToastStack<Element, HTMLElement>(region, host, {
      ResizeObserver,
      MutationObserver,
    });
  }, [region]);
}
