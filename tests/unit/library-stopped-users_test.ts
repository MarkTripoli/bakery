import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { stoppedUsersPhase } from "../../apps/web/src/pages/library/stopped-users.ts";

const read = (isPending: boolean, isError = false) => ({ isPending, isError });

test("with no organization in scope the turn-off dialog does not wait for reads that never run", () => {
  assertEquals(stoppedUsersPhase(null, [read(true), read(true)]), "unknown");
});

test("the turn-off dialog waits for every read and gives up on a failed one", () => {
  assertEquals(stoppedUsersPhase("o", [read(false), read(true)]), "loading");
  assertEquals(
    stoppedUsersPhase("o", [read(true), read(false, true)]),
    "unknown",
  );
  assertEquals(stoppedUsersPhase("o", [read(false), read(false)]), "ready");
});
