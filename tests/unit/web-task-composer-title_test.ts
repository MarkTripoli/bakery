import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  DERIVED_TITLE_LENGTH,
  derivedTitle,
} from "../../apps/web/src/pages/task-composer-title.ts";

test("the title is the first sentence without its closing full stop", () => {
  assertEquals(
    derivedTitle(
      "The Sign in button overlaps the footer. Fix it and add a test.",
    ),
    "The Sign in button overlaps the footer",
  );
});

test("the title is only the first line of a longer request", () => {
  assertEquals(
    derivedTitle("Tighten the summary\n\nShorten it to three lines."),
    "Tighten the summary",
  );
});

test("leading blank lines and spaces do not reach the title", () => {
  assertEquals(
    derivedTitle("\n  Add a notes line  \nmore"),
    "Add a notes line",
  );
});

test("a question or an exclamation also ends the first sentence and keeps its mark", () => {
  assertEquals(
    derivedTitle("Why is login slow? Find out."),
    "Why is login slow?",
  );
  assertEquals(derivedTitle("Ship it! Today."), "Ship it!");
});

test("a dot inside a word does not end the sentence", () => {
  assertEquals(
    derivedTitle("Rename v1.2 notes to release notes"),
    "Rename v1.2 notes to release notes",
  );
});

test("a long first line is cut at a word and never past the limit", () => {
  const title = derivedTitle("word ".repeat(120));
  assertEquals(title, "word ".repeat(16).trim());
  assert(title.length <= DERIVED_TITLE_LENGTH);
});

test("one unbroken word longer than the limit is cut at the limit", () => {
  assertEquals(derivedTitle("x".repeat(200)).length, DERIVED_TITLE_LENGTH);
});

test("an empty request has an empty title", () => {
  assertEquals(derivedTitle("   \n "), "");
});
