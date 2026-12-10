const store = (() => {
  let message: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => message,
    set: (next: string | null) => {
      message = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();

export const previewCommandNotice = store;
