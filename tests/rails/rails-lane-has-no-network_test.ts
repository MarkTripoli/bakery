import { assertThrows } from "@std/assert";
import { connect } from "node:net";

Deno.test("the rails lane refuses the network", () => {
  assertThrows(
    () => connect({ host: "127.0.0.1", port: 9 }).destroy(),
    Error,
    "Requires net access",
  );
});
