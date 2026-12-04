import {
  assertAlmostEquals,
  assertEquals,
  assertStrictEquals,
} from "@std/assert";
import {
  revealing,
  revealSelected,
  viewBefore,
} from "../../apps/web/src/pages/library/canvas-reveal.ts";

const room = { width: 600, height: 800, side: 24, end: 16, floor: 0.6 };
const view = { x: 0, y: 0, zoom: 1 };
const edges = (
  box: { x: number; y: number; width: number; height: number },
  shown: { x: number; y: number; zoom: number },
) => ({
  left: shown.x + box.x * shown.zoom,
  right: room.width - (shown.x + (box.x + box.width) * shown.zoom),
  top: shown.y + box.y * shown.zoom,
});

Deno.test("a box already clear of the panel leaves the diagram where it is", () => {
  const box = { x: 100, y: 100, width: 300, height: 100 };
  assertStrictEquals(revealing(box, view, room), view);
});

Deno.test("a box under the panel pans until it is 24 px clear", () => {
  const box = { x: 450, y: 100, width: 300, height: 100 };
  const shown = revealing(box, view, room);
  assertEquals(shown, { x: -174, y: 0, zoom: 1 });
  assertEquals(edges(box, shown).right, 24);
});

Deno.test("a box wider than the space beside the panel shrinks to fit it", () => {
  const box = { x: -50, y: 100, width: 720, height: 150 };
  const shown = revealing(box, view, room);
  assertAlmostEquals(shown.zoom, 552 / 720);
  assertAlmostEquals(edges(box, shown).left, 24);
  assertAlmostEquals(edges(box, shown).right, 24);
});

Deno.test("a box taller than the diagram keeps its top in view", () => {
  const box = { x: 100, y: 600, width: 300, height: 1200 };
  const shown = revealing(box, view, room);
  assertEquals(shown.zoom, 1);
  assertEquals(edges(box, shown).top, 16);
});

Deno.test("a box too wide even at the floor shows from its left edge", () => {
  const box = { x: 0, y: 100, width: 1400, height: 150 };
  const shown = revealing(box, view, room);
  assertEquals(shown.zoom, 0.6);
  assertAlmostEquals(edges(box, shown).left, 24);
});

Deno.test("a diagram already zoomed under the floor is not zoomed in", () => {
  const box = { x: 0, y: 100, width: 1400, height: 150 };
  assertEquals(revealing(box, { x: 0, y: 0, zoom: 0.4 }, room).zoom, 0.4);
});

Deno.test("closing the panel puts back the view from before it shrank", () => {
  const wide = { x: -50, y: 100, width: 720, height: 150 };
  const before = { x: 40, y: 16, zoom: 1 };
  const shown = revealSelected(wide, before, room, null);
  assertAlmostEquals(shown.view.zoom, 552 / 720);
  assertEquals(viewBefore(shown.rest!, room.width), before);
  assertEquals(viewBefore(shown.rest!, 900), { x: 190, y: 16, zoom: 1 });
});

Deno.test("the next step beside the panel gets the earlier zoom back", () => {
  const wide = { x: -50, y: 100, width: 720, height: 150 };
  const first = revealSelected(wide, view, room, null);
  const narrow = { x: 100, y: 300, width: 300, height: 100 };
  const next = revealSelected(narrow, first.view, room, first.rest);
  assertEquals(next.view.zoom, 1);
  assertEquals(viewBefore(next.rest!, room.width), null);
});

Deno.test("a box that only needs a pan leaves nothing to put back", () => {
  const box = { x: 450, y: 100, width: 300, height: 100 };
  assertEquals(revealSelected(box, view, room, null).rest, null);
});
