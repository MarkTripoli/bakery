import { test } from "node:test";
import { assertIsolatedLaneHome } from "../helpers/isolated-lane-home.ts";

test("the integration lane runs with an isolated HOME", () => {
  assertIsolatedLaneHome();
});
