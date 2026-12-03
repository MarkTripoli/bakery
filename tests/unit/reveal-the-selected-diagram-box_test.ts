import {
  assertAlmostEquals,
  assertEquals,
  assertStrictEquals,
} from "@std/assert";
import { revealing } from "../../apps/web/src/pages/library/canvas-reveal.ts";

const room = { width: 600, height: 800, side: 24, end: 16 };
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
