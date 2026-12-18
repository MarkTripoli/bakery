import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  applySidebars,
  DEFAULT_SIDEBARS,
  MENU_RAIL,
  parseSidebars,
  sidebarsForOrganization,
  TOOLS_DEFAULT,
} from "../../apps/web/src/shell/sidebar-widths.ts";

test("saved widths restore from storage and fall back on bad data", () => {
  assertEquals(
    parseSidebars('{"menu":300,"menuCollapsed":true,"tools":600}'),
    { menu: 300, menuCollapsed: true, tools: 600, toolsMinimized: false },
  );
  assertEquals(
    parseSidebars(
      '{"menu":300,"menuCollapsed":false,"tools":600,"toolsMinimized":true}',
    ),
    { menu: 300, menuCollapsed: false, tools: 600, toolsMinimized: true },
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

test("switching organization resets panes the new organization never saved", () => {
  const previous = {
    menu: 360,
    menuCollapsed: true,
    tools: 700,
    toolsMinimized: true,
  };
  assertEquals(sidebarsForOrganization([], previous, true), DEFAULT_SIDEBARS);
  const onlyPanels = sidebarsForOrganization(
    [{ pane: "panels", width: 30, minimized: false }],
    previous,
    true,
  );
  assertEquals(
    [onlyPanels.menu, onlyPanels.menuCollapsed, onlyPanels.toolsMinimized],
    [DEFAULT_SIDEBARS.menu, false, false],
  );
  assertEquals(
    sidebarsForOrganization([], previous, false),
    previous,
  );
});
