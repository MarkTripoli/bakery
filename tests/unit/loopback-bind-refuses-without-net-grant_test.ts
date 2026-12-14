import { test } from "node:test";
import { assertThrows } from "../helpers/assert.ts";
import { bindLoopbackCandidate } from "../fixtures/loopback-port-allocation.ts";
import { NotCapable } from "../../scripts/node-test/lane-guards.mjs";

function withNetGrant<T>(grant: string | undefined, run: () => T): T {
  const previous = process.env.BAKERY_TEST_ALLOW_NET;
  if (grant === undefined) delete process.env.BAKERY_TEST_ALLOW_NET;
  else process.env.BAKERY_TEST_ALLOW_NET = grant;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.BAKERY_TEST_ALLOW_NET;
    else process.env.BAKERY_TEST_ALLOW_NET = previous;
  }
}

test("a loopback bind without a net grant is refused before it touches a socket", () => {
  withNetGrant("(none)", () => {
    assertThrows(
      () => bindLoopbackCandidate(1),
      NotCapable,
      "Requires net access",
    );
  });
});
