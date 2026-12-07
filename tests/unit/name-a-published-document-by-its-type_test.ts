import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { documentName } from "../../apps/server/src/modules/work/task-targets.ts";

test("a published document takes its extension from its media type, never a forced .md", () => {
  assertEquals(documentName("Newsletter", "text/markdown"), "Newsletter.md");
  assertEquals(
    documentName("Newsletter", "text/markdown; charset=utf-8"),
    "Newsletter.md",
  );
  assertEquals(
    documentName("Newsletter", "application/json"),
    "Newsletter.json",
  );
  assertEquals(documentName("Newsletter", "text/plain"), "Newsletter.txt");
  assertEquals(documentName("Newsletter", "image/png"), "Newsletter");
  assertEquals(documentName("Q3 / Q4 plan", "text/plain"), "Q3 - Q4 plan.txt");
});
