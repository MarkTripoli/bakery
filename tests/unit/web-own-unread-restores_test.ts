import { beforeEach, test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import {
  arrivalsBeyondOwnRestores,
  forgetOwnUnreadRestores,
  noteOwnUnreadRestore,
} from "../../apps/web/src/notifications/ownUnreadRestores.ts";

beforeEach(() => forgetOwnUnreadRestores());

test("a restore recorded before the request hides the count rise it causes", () => {
  noteOwnUnreadRestore("org-a", 2, 1_000);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 3, 1_500), 1);
});

test("a cancelled restore hides nothing", () => {
  noteOwnUnreadRestore("org-a", 2, 1_000).cancel();
  assertEquals(arrivalsBeyondOwnRestores("org-a", 2, 1_500), 2);
});

test("settling lowers a restore to what the server changed", () => {
  noteOwnUnreadRestore("org-a", 5, 1_000).settle(1);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 3, 1_500), 2);
});

test("a restore in one organization never hides arrivals in another", () => {
  noteOwnUnreadRestore("org-a", 2, 1_000);
  assertEquals(arrivalsBeyondOwnRestores("org-b", 2, 1_500), 2);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 2, 1_500), 0);
});

test("a restore expires after its window", () => {
  noteOwnUnreadRestore("org-a", 2, 1_000);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 2, 17_000), 2);
});

test("an unread rise from the person's own Undo is not an arrival", () => {
  noteOwnUnreadRestore("org-a", 32, 1_000);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 32, 1_500), 0);
});

test("a real arrival with no restore is announced", () => {
  assertEquals(arrivalsBeyondOwnRestores("org-a", 1, 1_000), 1);
});

test("an arrival beside a restore counts only the rows beyond the restore", () => {
  noteOwnUnreadRestore("org-a", 3, 1_000);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 4, 1_200), 1);
  assertEquals(arrivalsBeyondOwnRestores("org-a", 1, 1_300), 1);
});
