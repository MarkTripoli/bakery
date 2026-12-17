import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { routerTarget } from "../../apps/web/src/components/ui/router-path.ts";

test("an app path goes to the router as it is", () => {
  assertEquals(routerTarget("/tasks"), { to: "/tasks", search: "", hash: "" });
  assertEquals(routerTarget("/library/workflows/abc"), {
    to: "/library/workflows/abc",
    search: "",
    hash: "",
  });
});

test("an app path with a query or a fragment is split for the router", () => {
  assertEquals(routerTarget("/files?path=docs&page=2"), {
    to: "/files",
    search: "?path=docs&page=2",
    hash: "",
  });
  assertEquals(routerTarget("/tasks#top"), {
    to: "/tasks",
    search: "",
    hash: "top",
  });
  assertEquals(routerTarget("/files?path=docs#row-3"), {
    to: "/files",
    search: "?path=docs",
    hash: "row-3",
  });
});

test("an outside or relative href stays a plain link", () => {
  assertEquals(routerTarget("https://example.com/x"), null);
  assertEquals(routerTarget("//example.com/x"), null);
  assertEquals(routerTarget("tasks"), null);
});
