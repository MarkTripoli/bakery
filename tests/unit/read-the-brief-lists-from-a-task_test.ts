import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { briefLists } from "../../apps/server/src/modules/work/brief-sections.ts";
import { presetBriefInputs } from "../../apps/server/src/modules/work/workflow-presets.ts";
import { renderTaskBrief } from "../../apps/worker/src/task-brief.ts";
import { registeredWorkerActionInputSchema } from "../../packages/contracts/src/contracts.ts";

const DESCRIPTION = [
  "People lose their draft when the page reloads.",
  "",
  "## Acceptance criteria",
  "",
  "- [ ] A reload keeps the draft",
  "- [x] Signing out clears it",
  "  including drafts on other tabs",
  "",
  "    - and in private windows",
  "1. A failed save says so,",
  "and offers to try again",
  "",
  "A closing remark that is not a criterion.",
  "",
  "### UI surfaces:",
  "* Task page",
  "",
  "## Out of scope ##",
  "- Offline editing",
  "```",
  "- not a list item",
  "```",
  "## Notes",
  "- Not part of any list",
].join("\n");

const LISTS = {
  acceptanceCriteria: [
    "A reload keeps the draft",
    "Signing out clears it including drafts on other tabs - and in private windows",
    "A failed save says so, and offers to try again",
  ],
  uiSurfaces: ["Task page"],
  outOfScope: ["Offline editing"],
};

test("the lists under a task description's headings become brief fields (#429)", () => {
  assertEquals(briefLists(DESCRIPTION), LISTS);
  assertEquals(briefLists(DESCRIPTION.replaceAll("\n", "\r\n")), LISTS);
});

test("a brief list that is empty or can't be carried whole is left out (#429)", () => {
  const section = (items: string[]) =>
    ["## Acceptance criteria", ...items, "## Out of scope", "- Billing"].join(
      "\n",
    );
  const rest = { outOfScope: ["Billing"] };
  const many = Array.from({ length: 33 }, (_, index) => `- check ${index}`);
  assertEquals(briefLists(section(many)), rest);
  assertEquals(briefLists(section([`- ${"x".repeat(1001)}`])), rest);
  assertEquals(briefLists(section(["Prose only.", "- [ ] "])), rest);
  assertEquals(briefLists("Just a sentence.\n- a stray bullet"), {});
  assertEquals(
    briefLists(section(many.slice(0, 32))).acceptanceCriteria?.length,
    32,
  );
});

test("the frozen brief carries the lists to the published document (#429)", () => {
  const { brief } = presetBriefInputs({
    title: "Keep drafts",
    description: DESCRIPTION,
    task_type: "feature",
  });
  const input = registeredWorkerActionInputSchema("task.brief").parse({
    brief,
  });
  const published = JSON.parse(
    new TextDecoder().decode(
      renderTaskBrief(input as Parameters<typeof renderTaskBrief>[0], null)
        .bytes,
    ),
  );
  assertEquals(published.acceptanceCriteria, LISTS.acceptanceCriteria);
  assertEquals(published.uiSurfaces, LISTS.uiSurfaces);
  assertEquals(published.outOfScope, LISTS.outOfScope);
  assertEquals(published.schema, "bakery.task-brief/v1");
});
