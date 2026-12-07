Deno.test("the child test fails", () => {
  throw new Error("CHILD_TEST_FAILED");
});
