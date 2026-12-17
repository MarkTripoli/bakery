import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import {
  DAY_GROUP_ORDER,
  dayGroupOf,
  firstSentence,
  groupByDay,
  isMentionKind,
  isNotificationView,
  NOTIFICATION_COPY,
  NOTIFICATION_VIEWS,
} from "../../apps/web/src/notifications/presentation.ts";
import { englishCatalog } from "../../packages/i18n/src/catalog.ts";

const KINDS = [
  "mention",
  "comment_mention",
  "comment",
  "run_completed",
  "run_failed",
  "run_stopped",
  "step_failed",
  "approval_requested",
  "question_asked",
  "document_version",
  "label_hold",
] as const;

test("every kind has wording, and every string exists in the catalog", () => {
  assertEquals(Object.keys(NOTIFICATION_COPY).sort(), [...KINDS].sort());
  for (const kind of KINDS) {
    const copy = NOTIFICATION_COPY[kind];
    assert(copy.headline in englishCatalog, `${kind} headline is translated`);
    if (copy.stoppedBecause !== undefined) {
      assert(
        copy.stoppedBecause in englishCatalog,
        `${kind} sentence headline is translated`,
      );
    }
    if (copy.destination !== undefined) {
      assert(
        copy.destination in englishCatalog,
        `${kind} destination is translated`,
      );
    }
  }
});

test("the kinds with no person behind them draw an event tile", () => {
  // A person caused the first three; the rest are the system reporting itself,
  // so the actor lane must not pretend there is an avatar.
  for (const kind of ["mention", "comment_mention", "comment"] as const) {
    assertEquals(NOTIFICATION_COPY[kind].lane, "person");
  }
  for (
    const kind of [
      "run_completed",
      "run_failed",
      "run_stopped",
      "step_failed",
      "approval_requested",
      "question_asked",
      "document_version",
    ] as const
  ) {
    assertEquals(NOTIFICATION_COPY[kind].lane, "event");
    assert(NOTIFICATION_COPY[kind].tile, `${kind} names its tile`);
  }
});

test("only the two mention kinds reach the Mentions view", () => {
  assertEquals(
    KINDS.filter(isMentionKind),
    ["mention", "comment_mention"],
  );
});

test("the views are exactly the contract's three spellings", () => {
  assertEquals([...NOTIFICATION_VIEWS], ["all", "unread", "mentions"]);
  for (const view of NOTIFICATION_VIEWS) assert(isNotificationView(view));
  for (const other of ["", "archived", "ALL", null, 3, undefined]) {
    assertEquals(isNotificationView(other), false);
  }
});

test("day groups follow the viewer's calendar, not the server's", () => {
  // A date built at local midnight must land in that local day whatever the
  // host time zone is, which is why this is compared as a group and not as a
  // raw timestamp.
  const now = new Date();
  const daysAgo = (n: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - n);
    d.setHours(12, 0, 0, 0);
    return d.toISOString();
  };
  assertEquals(dayGroupOf(daysAgo(0), now), "today");
  assertEquals(dayGroupOf(daysAgo(1), now), "yesterday");
  assertEquals(dayGroupOf(daysAgo(3), now), "thisWeek");
  assertEquals(dayGroupOf(daysAgo(30), now), "older");
  // A future timestamp (clock skew between hosts) reads as today, never a
  // negative day count.
  assertEquals(dayGroupOf(daysAgo(-1), now), "today");
});

test("grouping keeps newest-first order and drops empty headings", () => {
  const now = new Date();
  const at = (n: number, id: string) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
    d.setHours(12, 0, 0, 0);
    return { id, createdAt: d.toISOString() };
  };
  const rows = [
    at(0, "a"),
    at(0, "b"),
    at(2, "c"),
    at(40, "d"),
  ] as never[];
  const groups = groupByDay(rows, now);
  assertEquals(groups.map(([group]) => group), ["today", "thisWeek", "older"]);
  assertEquals(groups[0][1].map((row) => row.id), ["a", "b"]);
  // "yesterday" had no rows, so it must not draw an empty heading.
  assertEquals(groups.some(([group]) => group === "yesterday"), false);
  assertEquals([...DAY_GROUP_ORDER], [
    "today",
    "yesterday",
    "thisWeek",
    "older",
  ]);
});

test("a stopped row keeps the first sentence of the stored reason (#429)", () => {
  assertEquals(
    firstSentence(
      "The plan needs changes. The review asked for them, so nothing was built. Read the review, then start a new run.",
    ),
    "The plan needs changes.",
  );
  assertEquals(
    firstSentence("The fix and the review disagree."),
    "The fix and the review disagree.",
  );
  assertEquals(firstSentence("No full stop"), "No full stop");
});
