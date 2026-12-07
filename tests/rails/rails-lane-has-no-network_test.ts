import { test } from "node:test";
import { assertThrows } from "../helpers/assert.ts";
import { connect } from "node:net";

test("the rails lane refuses the network", () => {
  assertThrows(
    () => connect({ host: "127.0.0.1", port: 9 }).destroy(),
    Error,
    "Requires net access",
  );
});
