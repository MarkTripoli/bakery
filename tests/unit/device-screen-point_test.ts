import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { devicePointOf } from "../../apps/web/src/pages/task-tools/device-screen-point.ts";

const glass = { left: 100, top: 50, width: 200, height: 400 };

test("a click maps onto the shown frame as a fraction of its width and height", () => {
  assertEquals(
    devicePointOf(glass, { width: 1080, height: 2160 }, { x: 200, y: 250 }),
    { x: 0.5, y: 0.5 },
  );
});

test("a click in the letterbox of a frame that does not fill the glass lands on nothing", () => {
  const wide = { width: 1080, height: 1080 };
  assertEquals(devicePointOf(glass, wide, { x: 200, y: 60 }), null);
  assertEquals(devicePointOf(glass, wide, { x: 200, y: 250 }), {
    x: 0.5,
    y: 0.5,
  });
});

test("a frame of unknown size is taken to fill the glass", () => {
  assertEquals(
    devicePointOf(glass, { width: 0, height: 0 }, { x: 300, y: 450 }),
    {
      x: 1,
      y: 1,
    },
  );
  assertEquals(
    devicePointOf(glass, { width: 0, height: 0 }, { x: 99, y: 60 }),
    null,
  );
});
