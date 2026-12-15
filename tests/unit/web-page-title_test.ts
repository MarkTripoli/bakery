import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { formatPageTitle } from "../../apps/web/src/shell/page-title.ts";

test("a page title names the page, then its area, then Bakery", () => {
  assertEquals(
    formatPageTitle("People", "Settings"),
    "People · Settings · Bakery",
  );
});

test("a page with no name of its own reads Bakery", () => {
  assertEquals(formatPageTitle(undefined, "  "), "Bakery");
});

test("a repeated or padded part appears once", () => {
  assertEquals(
    formatPageTitle(" Machines\n ", "Machines"),
    "Machines · Bakery",
  );
  assertEquals(formatPageTitle("Bakery", "Tasks"), "Tasks · Bakery");
});
