import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { problemIndexFrom } from "../../apps/web/src/components/code-editor/code-problem-order.ts";

const positions = [10, 40, 90];

test("F8 goes to the next problem after the cursor", () => {
  assertEquals(problemIndexFrom(positions, 0, 1), 0);
  assertEquals(problemIndexFrom(positions, 10, 1), 1);
  assertEquals(problemIndexFrom(positions, 41, 1), 2);
});

test("F8 after the last problem wraps to the first", () => {
  assertEquals(problemIndexFrom(positions, 90, 1), 0);
  assertEquals(problemIndexFrom(positions, 500, 1), 0);
});

test("Shift+F8 goes to the problem before the cursor and wraps to the last", () => {
  assertEquals(problemIndexFrom(positions, 91, -1), 2);
  assertEquals(problemIndexFrom(positions, 40, -1), 0);
  assertEquals(problemIndexFrom(positions, 10, -1), 2);
  assertEquals(problemIndexFrom(positions, 0, -1), 2);
});

test("a file with no problems has nowhere to go", () => {
  assertEquals(problemIndexFrom([], 5, 1), null);
  assertEquals(problemIndexFrom([], 5, -1), null);
});
