import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  initialPaneSize,
  paneAfterKey,
  resizedPane,
} from "../../apps/web/src/components/workflow/pane-size.ts";

test("panel widths stay inside their limits and snap to quarters", () => {
  assertEquals(resizedPane("panels", 5), { width: 18, minimized: false });
  assertEquals(resizedPane("panels", 99), { width: 32, minimized: false });
  assertEquals(resizedPane("panels", 20.13), {
    width: 20.25,
    minimized: false,
  });
  assertEquals(initialPaneSize("nav"), { width: 15, minimized: true });
});

test("panel keys resize toward the pointer side and Enter minimizes", () => {
  const size = { width: 23, minimized: false };
  assertEquals(paneAfterKey("panels", size, "ArrowLeft", -1)?.width, 24);
  assertEquals(paneAfterKey("panels", size, "ArrowRight", 1)?.width, 24);
  assertEquals(paneAfterKey("panels", size, "Home", 1)?.width, 18);
  assertEquals(paneAfterKey("panels", size, "End", 1)?.width, 32);
  assertEquals(paneAfterKey("panels", size, "Enter", 1), {
    width: 23,
    minimized: true,
  });
  assertEquals(paneAfterKey("panels", size, "Tab", 1), undefined);
});
