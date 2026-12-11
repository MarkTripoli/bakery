import { test } from "node:test";
test("the child test fails", () => {
  throw new Error("CHILD_TEST_FAILED");
});
