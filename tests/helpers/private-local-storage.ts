const entries = new Map<string, string>();

const storageOfThisTestFile: Storage = {
  get length() {
    return entries.size;
  },
  key: (index: number) => [...entries.keys()][index] ?? null,
  getItem: (key: string) => entries.get(key) ?? null,
  setItem: (key: string, value: string) => void entries.set(key, String(value)),
  removeItem: (key: string) => void entries.delete(key),
  clear: () => entries.clear(),
};

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: storageOfThisTestFile,
});
