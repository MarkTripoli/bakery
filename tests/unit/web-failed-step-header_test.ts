import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { everyStepPage } from "../../apps/web/src/api/every-step-page.ts";
import { latestFailedStep } from "../../apps/web/src/pages/task-conversation/failed-step.ts";

type Step = { stepKey: string; status: string };

test("the header takes the latest failed step, not an earlier recovered one (#1989)", () => {
  const steps: Step[] = [
    { stepKey: "build", status: "failed" },
    { stepKey: "review", status: "completed" },
    { stepKey: "pr_description", status: "failed" },
  ];
  assertEquals(latestFailedStep(steps)?.stepKey, "pr_description");
  assertEquals(
    latestFailedStep([{ stepKey: "review", status: "completed" }]),
    undefined,
  );
});

test("the failed step is read from every page of steps (#1989)", async () => {
  const pages: Record<string, { items: Step[]; nextCursor: string | null }> = {
    first: {
      items: [{ stepKey: "review", status: "completed" }],
      nextCursor: "second",
    },
    second: {
      items: [{ stepKey: "pr_description", status: "failed" }],
      nextCursor: null,
    },
  };
  const cursors: (string | undefined)[] = [];
  const read = await everyStepPage((cursor: string | undefined) => {
    cursors.push(cursor);
    return Promise.resolve(pages[cursor ?? "first"]!);
  });
  assertEquals(cursors, [undefined, "second"]);
  assertEquals(latestFailedStep(read.items)?.stepKey, "pr_description");
});
