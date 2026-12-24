import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  isLibraryModel,
  isLibraryModelPath,
} from "../../apps/web/src/pages/files/files-state.ts";

test("the models folder and its entries are left out of the Library copy", () => {
  assertEquals(isLibraryModelPath("/library/agents"), true);
  assertEquals(isLibraryModelPath("/library/agents/coder"), true);
  assertEquals(isLibraryModelPath("/library/workflows"), false);
  assertEquals(isLibraryModel({ path: "/library/agents", kind: null }), true);
  assertEquals(
    isLibraryModel({ path: "/library/agents/coder", kind: "agent" }),
    true,
  );
  assertEquals(
    isLibraryModel({ path: "/library/workflows/release", kind: "workflow" }),
    false,
  );
  assertEquals(
    isLibraryModel({ path: "/personal/notes/agents", kind: "agent" }),
    false,
  );
});
