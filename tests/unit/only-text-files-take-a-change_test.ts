import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { takesTextChange } from "../../packages/contracts/src/task-target-types.ts";

test("only text and Markdown files take a change (#446)", () => {
  assertEquals(
    [
      "text/markdown",
      "text/plain; charset=utf-8",
      "Text/Markdown",
      "image/png",
      "text/html",
      "application/json",
      "",
    ].map(takesTextChange),
    [true, true, true, false, false, false, false],
  );
});
