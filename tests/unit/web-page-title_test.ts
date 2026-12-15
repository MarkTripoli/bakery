import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  formatPageTitle,
  titleFromOutline,
} from "../../apps/web/src/shell/page-title.ts";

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

test("a heading inside a dialog never names the page", () => {
  assertEquals(
    titleFromOutline({
      headings: [
        { text: "Delete machine?", inDialog: true },
        { text: "build-01", inDialog: false },
      ],
      crumbs: ["Machines", "build-01"],
      loading: false,
    }),
    { title: "build-01 · Machines · Bakery", settled: true },
  );
});

test("a page with no heading of its own falls back to its last breadcrumb", () => {
  assertEquals(
    titleFromOutline({
      headings: [{ text: "Rename", inDialog: true }, {
        text: " ",
        inDialog: false,
      }],
      crumbs: ["Settings", "Passkeys"],
      loading: false,
    }),
    { title: "Passkeys · Settings · Bakery", settled: true },
  );
});

test("a loading page shows only its area and is not settled", () => {
  assertEquals(
    titleFromOutline({
      headings: [{ text: "Machine", inDialog: false }],
      crumbs: ["Machines", "Machine"],
      loading: true,
    }),
    { title: "Machines · Bakery", settled: false },
  );
});
