import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { briefEdit } from "../../apps/server/src/modules/delivery/run-decisions.ts";

test("a line added to the brief after the run started is a recorded brief edit (#2015)", () => {
  const edit = briefEdit(
    "Retry failed uploads twice.\n\n- [ ] Retries stop after two tries.",
    "Retry failed uploads twice.\n\n- [ ] Retries stop after two tries.\n- [ ] Log each retry with its attempt number.",
  );
  assertEquals(edit?.kind, "brief_edit");
  assertEquals(edit?.addedLines, [
    "- [ ] Log each retry with its attempt number.",
  ]);
  assertEquals(edit?.removedLines, []);
});

test("a removed brief line is recorded so the builder can drop it (#2015)", () => {
  const edit = briefEdit(
    "Keep the cache.\nDrop the old flag.",
    "Keep the cache.",
  );
  assertEquals(edit?.addedLines, []);
  assertEquals(edit?.removedLines, ["Drop the old flag."]);
});

test("an unchanged brief, or one that only moved blank lines, records no edit (#2015)", () => {
  assertEquals(briefEdit("One.\nTwo.", "One.\nTwo."), null);
  assertEquals(briefEdit("One.\nTwo.", "One.\n\nTwo.\n"), null);
});
