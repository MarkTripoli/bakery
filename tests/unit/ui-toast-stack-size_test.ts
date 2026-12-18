import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  TOAST_STACK_SIZE,
  type ToastObservers,
  watchToastStack,
} from "../../apps/web/src/components/shell/use-toast-stack-size.ts";

type Toast = { top: number; bottom: number };

function harness() {
  const toasts: {
    getBoundingClientRect(): { top: number; bottom: number; height: number };
  }[] = [];
  const region = { children: toasts };
  const style = new Map<string, string>();
  const host = {
    style: {
      setProperty: (name: string, value: string) => style.set(name, value),
      removeProperty: (name: string) => style.delete(name),
    },
  };
  const resized: (() => void)[] = [];
  const mutated: (() => void)[] = [];
  const observed = new Set<unknown>();
  const observers: ToastObservers<typeof region, (typeof toasts)[number]> = {
    ResizeObserver: class {
      constructor(callback: () => void) {
        resized.push(callback);
      }
      observe(target: unknown) {
        observed.add(target);
      }
      disconnect() {
        observed.clear();
      }
    },
    MutationObserver: class {
      constructor(callback: () => void) {
        mutated.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  };
  const add = (box: Toast) => {
    const toast = {
      box,
      getBoundingClientRect: () => ({
        ...toast.box,
        height: toast.box.bottom - toast.box.top,
      }),
    };
    toasts.push(toast);
    mutated.forEach((callback) => callback());
    return toast;
  };
  return { region, host, style, observers, observed, resized, add };
}

test("no toast measures the stack as 0px", () => {
  const { region, host, style, observers } = harness();
  watchToastStack(region, host, observers);
  assertEquals(style.get(TOAST_STACK_SIZE), "0px");
});

test("one toast measures its own height, rounded up", () => {
  const { region, host, style, observers, add } = harness();
  watchToastStack(region, host, observers);
  add({ top: 700, bottom: 747.5 });
  assertEquals(style.get(TOAST_STACK_SIZE), "48px");
});

test("a stack measures from the top toast to the bottom one and ignores hidden ones", () => {
  const { region, host, style, observers, add } = harness();
  watchToastStack(region, host, observers);
  add({ top: 700, bottom: 748 });
  add({ top: 640, bottom: 692 });
  add({ top: 0, bottom: 0 });
  assertEquals(style.get(TOAST_STACK_SIZE), "108px");
});

test("an added toast is observed, and a resize re-measures", () => {
  const { region, host, style, observers, observed, resized, add } = harness();
  watchToastStack(region, host, observers);
  const toast = add({ top: 700, bottom: 748 });
  assertEquals(observed.has(toast), true);
  toast.box = { top: 660, bottom: 748 };
  resized.forEach((callback) => callback());
  assertEquals(style.get(TOAST_STACK_SIZE), "88px");
});

test("unmounting removes the variable", () => {
  const { region, host, style, observers, add } = harness();
  const stop = watchToastStack(region, host, observers);
  add({ top: 700, bottom: 748 });
  stop();
  assertEquals(style.has(TOAST_STACK_SIZE), false);
});
