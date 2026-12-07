import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { stepsUntilWaiting } from "../../apps/web/src/pages/task-step-approval/steps-until-waiting.ts";

type Step = { stepKey: string; status: string };

const pages: Record<string, { items: Step[]; nextCursor: string | null }> = {
  first: {
    items: ["brief", "questions", "research", "outline"].map((stepKey) => ({
      stepKey,
      status: "finished",
    })),
    nextCursor: "second",
  },
  second: {
    items: [
      { stepKey: "outline_review", status: "finished" },
      { stepKey: "plan_signoff.approve", status: "waiting" },
    ],
    nextCursor: null,
  },
};

const readerOf =
  (cursors: (string | undefined)[]) => (cursor: string | undefined) => {
    cursors.push(cursor);
    return Promise.resolve(pages[cursor ?? "first"]!);
  };

test("the approval page reads on to the page that holds the waiting step and names a lean sign-off from every page it read (#429)", async () => {
  const cursors: (string | undefined)[] = [];
  const read = await stepsUntilWaiting(readerOf(cursors));
  assertEquals(cursors, [undefined, "second"]);
  assertEquals(read.items.length, 6);
  assertEquals(
    read.items.find((item) => item.status === "waiting")?.stepKey,
    "outline_signoff.approve",
  );
});

test("the approval page stops reading once a page holds a waiting step (#429)", async () => {
  const cursors: (string | undefined)[] = [];
  const read = await stepsUntilWaiting((cursor) => {
    cursors.push(cursor);
    return Promise.resolve({
      items: [{ stepKey: "outline", status: "waiting" }],
      nextCursor: "second",
    });
  });
  assertEquals(cursors, [undefined]);
  assertEquals(read.items.length, 1);
});
