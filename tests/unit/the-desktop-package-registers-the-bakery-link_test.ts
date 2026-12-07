import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { readFile } from "node:fs/promises";

// Installing the desktop package must register the bakery:// scheme and hand its address to the app.
// The built package is checked in CI (apps/desktop/e2e/check_bundle.py); this holds its source to
// the same rule where every pull request runs.
const conf = JSON.parse(
  await readFile("apps/desktop/src-tauri/tauri.conf.json", "utf8"),
);
const template = await readFile(
  "apps/desktop/src-tauri/bakery.desktop",
  "utf8",
);

test("the desktop entry's Exec passes the address to the app", () => {
  const exec = template.split("\n").find((line) => line.startsWith("Exec="));
  assert(exec, "the template has an Exec line");
  assert(exec.trim().endsWith("%u"), `Exec must end with %u: ${exec}`);
});

test("the package uses that entry and registers the bakery scheme", () => {
  assertEquals(conf.bundle.linux.deb.desktopTemplate, "bakery.desktop");
  assertEquals(conf.plugins["deep-link"].desktop.schemes, ["bakery"]);
  assert(
    template.includes("{{#if mime_type}}MimeType={{mime_type}}"),
    "the entry carries the scheme the bundler adds",
  );
  assert(conf.bundle.targets.includes("deb"), "the Linux package is a deb");
});
