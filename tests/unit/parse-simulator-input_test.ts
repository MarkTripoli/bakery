import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  adbInputArguments,
  parseSimulatorInput,
  parseWindowSize,
  pngSize,
} from "../../apps/worker/src/simulator-input.ts";

test("the window size is the override when the device has one", () => {
  assertEquals(parseWindowSize("Physical size: 1080x2400\n"), {
    width: 1080,
    height: 2400,
  });
  assertEquals(
    parseWindowSize("Physical size: 1080x2400\nOverride size: 720x1600\n"),
    { width: 720, height: 1600 },
  );
  assertEquals(parseWindowSize("error: closed"), null);
});

test("a png header gives the frame size and anything else gives none", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(png.buffer).setUint32(16, 1080);
  new DataView(png.buffer).setUint32(20, 2400);
  assertEquals(pngSize(png), { width: 1080, height: 2400 });
  assertEquals(pngSize(png.slice(0, 20)), null);
  assertEquals(pngSize(new Uint8Array(24)), null);
});

test("only a tap, a known key or typable text is an input", () => {
  assertEquals(parseSimulatorInput({ kind: "key", key: "back" }), {
    kind: "key",
    key: "back",
  });
  assertEquals(parseSimulatorInput({ kind: "key", key: "constructor" }), null);
  assertEquals(parseSimulatorInput({ kind: "tap", x: -0.1, y: 0 }), null);
  assertEquals(
    parseSimulatorInput({ kind: "text", text: "line\nbreak" }),
    null,
  );
  assertEquals(parseSimulatorInput(null), null);
});

test("a tap on the far edge stays on the screen", () => {
  assertEquals(
    adbInputArguments({ kind: "tap", x: 1, y: 0 }, { width: 100, height: 50 }),
    ["shell", "input", "tap", "99", "0"],
  );
});
