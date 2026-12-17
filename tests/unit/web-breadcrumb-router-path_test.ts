import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { isRouterPath } from "../../apps/web/src/components/ui/router-path.ts";

test("an app path goes to the router", () => {
  assertEquals(isRouterPath("/tasks"), true);
  assertEquals(isRouterPath("/library/workflows/abc"), true);
});

test("an outside, query or fragment href stays a plain link", () => {
  assertEquals(isRouterPath("https://example.com/x"), false);
  assertEquals(isRouterPath("//example.com/x"), false);
  assertEquals(isRouterPath("/files?path=docs"), false);
  assertEquals(isRouterPath("/tasks#top"), false);
  assertEquals(isRouterPath("tasks"), false);
});
