import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  clearBriefDrafts,
  keepBriefDraft,
  readBriefDraft,
} from "../../apps/web/src/app/brief-draft.ts";

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

function withStorage(run: (storage: Storage) => void) {
  const storage = memoryStorage();
  const before = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: storage,
  });
  try {
    run(storage);
  } finally {
    if (before) Object.defineProperty(globalThis, "sessionStorage", before);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

const draft = { title: "Release", description: "Unsaved words" };

test("a brief draft belongs to the person who wrote it", () => {
  withStorage(() => {
    keepBriefDraft({ principalId: "ana", taskId: "t1" }, draft);
    assertEquals(readBriefDraft({ principalId: "ana", taskId: "t1" }), draft);
    assertEquals(readBriefDraft({ principalId: "ben", taskId: "t1" }), null);
  });
});

test("clearing brief drafts removes every person's drafts and nothing else", () => {
  withStorage((storage) => {
    keepBriefDraft({ principalId: "ana", taskId: "t1" }, draft);
    keepBriefDraft({ principalId: "ben", taskId: "t2" }, draft);
    storage.setItem("bakery.other", "kept");
    clearBriefDrafts();
    assertEquals(readBriefDraft({ principalId: "ana", taskId: "t1" }), null);
    assertEquals(readBriefDraft({ principalId: "ben", taskId: "t2" }), null);
    assertEquals(storage.getItem("bakery.other"), "kept");
  });
});
