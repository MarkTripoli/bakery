import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  nextResizeValue,
  railKeyAction,
  RESIZE_KEY_STEP,
} from "../../packages/ui/src/atoms/resize-math.ts";
import {
  applySidebars,
  DEFAULT_SIDEBARS,
  MENU_RAIL,
  parseSidebars,
  TOOLS_DEFAULT,
} from "../../packages/ui/src/atoms/sidebar-widths.ts";

test("arrow keys move the tool panel's left edge one step, inside the limits", () => {
  assertEquals(
    nextResizeValue("ArrowLeft", 544, 320, 720, "left"),
    544 + RESIZE_KEY_STEP,
  );
  assertEquals(nextResizeValue("ArrowRight", 544, 320, 720, "left"), 528);
  assertEquals(nextResizeValue("ArrowRight", 330, 320, 720, "left"), 320);
  assertEquals(nextResizeValue("ArrowLeft", 712, 320, 720, "left"), 720);
});

test("arrow keys grow the menu to the right", () => {
  assertEquals(nextResizeValue("ArrowRight", 244, 200, 360, "right"), 260);
  assertEquals(nextResizeValue("ArrowLeft", 244, 200, 360, "right"), 228);
});

test("Home and End jump to the limits; other keys do nothing", () => {
  assertEquals(nextResizeValue("Home", 500, 320, 720, "left"), 320);
  assertEquals(nextResizeValue("End", 500, 320, 720, "left"), 720);
  assertEquals(nextResizeValue("Enter", 500, 320, 720, "left"), null);
});

test("saved widths restore from storage and fall back on bad data", () => {
  assertEquals(
    parseSidebars('{"menu":300,"menuCollapsed":true,"tools":600}'),
    { menu: 300, menuCollapsed: true, tools: 600 },
  );
  assertEquals(parseSidebars("not json"), DEFAULT_SIDEBARS);
  assertEquals(parseSidebars(null).tools, TOOLS_DEFAULT);
});

test("side by side, the menu wins and the centre keeps 480 px", () => {
  const max = { menu: 360, menuCollapsed: false, tools: 720 };
  const wide = applySidebars(max, 1440);
  assertEquals([wide.menu.width, wide.tools.width], [360, 590]);
  const narrow = applySidebars(max, 1280);
  assertEquals([narrow.menu.width, narrow.tools.width], [360, 430]);
  const defaults = applySidebars(DEFAULT_SIDEBARS, 1440);
  assertEquals([defaults.menu.width, defaults.tools.width], [244, 544]);
});

test("under 1280 the tool panel is a sheet that does not count against the centre", () => {
  const sheet = applySidebars(
    { menu: 360, menuCollapsed: false, tools: 720 },
    1200,
  );
  assertEquals(sheet.tools.width, 720);
  assertEquals(applySidebars(DEFAULT_SIDEBARS, 900).tools.max, 540);
});

test("the menu becomes the icon rail at 1024-1099 and when collapsed", () => {
  assertEquals(applySidebars(DEFAULT_SIDEBARS, 1050).menu.width, MENU_RAIL);
  assertEquals(applySidebars(DEFAULT_SIDEBARS, 1050).menu.resizable, false);
  assertEquals(
    applySidebars({ ...DEFAULT_SIDEBARS, menuCollapsed: true }, 1440).menu
      .width,
    MENU_RAIL,
  );
});

test("phones get no handles", () => {
  const phone = applySidebars(DEFAULT_SIDEBARS, 390);
  assertEquals([phone.menu.resizable, phone.tools.resizable], [false, false]);
});

test("on the collapsed rail only Enter and End expand the menu", () => {
  assertEquals(railKeyAction("Enter"), "expand");
  assertEquals(railKeyAction("End"), "expand");
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "Tab", "a"]) {
    assertEquals(railKeyAction(key), "ignore");
  }
});
