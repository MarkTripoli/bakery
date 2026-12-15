import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  arrivalsBeyondOwnRestores,
  forgetOwnUnreadRestores,
  noteOwnUnreadRestore,
} from "../../apps/web/src/notifications/ownUnreadRestores.ts";

test("an unread rise from the person's own Undo is not an arrival", () => {
  forgetOwnUnreadRestores();
  noteOwnUnreadRestore(32, 1_000);
  assertEquals(arrivalsBeyondOwnRestores(32, 1_500), 0);
});

test("a real arrival with no restore is announced", () => {
  forgetOwnUnreadRestores();
  assertEquals(arrivalsBeyondOwnRestores(1, 1_000), 1);
});

test("an arrival beside a restore counts only the rows beyond the restore", () => {
  forgetOwnUnreadRestores();
  noteOwnUnreadRestore(3, 1_000);
  assertEquals(arrivalsBeyondOwnRestores(4, 1_200), 1);
  assertEquals(arrivalsBeyondOwnRestores(1, 1_300), 1);
});

test("a restore the count never showed expires and does not hide a later arrival", () => {
  forgetOwnUnreadRestores();
  noteOwnUnreadRestore(5, 1_000);
  assertEquals(arrivalsBeyondOwnRestores(1, 60_000), 1);
});
