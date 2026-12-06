import { assertEquals } from "@std/assert";
import { createTranslator } from "@bakery/i18n";
import { withStoredOutlineSignOff } from "../../apps/web/src/api/stored-outline-sign-off.ts";
import { stepTitle } from "../../apps/web/src/pages/task-timeline.ts";

const page = (...stepKeys: string[]) => ({
  items: stepKeys.map((stepKey) => ({ stepKey })),
  nextCursor: null,
});

const english = createTranslator({ locale: "en", surface: "unit" });

const titleOfSignOff = (stored: ReturnType<typeof page>) =>
  stepTitle(english, {
    stepKey: withStoredOutlineSignOff(stored).items.at(-1)!.stepKey,
  });

Deno.test("a lean run stored before the outline sign-off was renamed still reads Approve the outline (#429)", () => {
  const stored = page(
    "brief",
    "questions",
    "research",
    "outline",
    "outline_review",
    "plan_signoff.approve",
  );
  assertEquals(
    withStoredOutlineSignOff(stored).items.map((item) => item.stepKey).at(-1),
    "outline_signoff.approve",
  );
  assertEquals(titleOfSignOff(stored), "Approve the outline");
});

Deno.test("a plan sign-off of a run that wrote a plan keeps its name, with or without an outline before it (#429)", () => {
  for (
    const stored of [
      page("brief", "plan", "plan_size", "plan_signoff.approve"),
      page("brief", "design", "outline", "plan", "plan_signoff.approve"),
    ]
  ) {
    assertEquals(withStoredOutlineSignOff(stored), stored);
    assertEquals(titleOfSignOff(stored), "Approve the plan");
  }
});

Deno.test("a run already on the renamed key is left as it is (#429)", () => {
  const current = page("brief", "outline", "outline_signoff.approve");
  assertEquals(withStoredOutlineSignOff(current), current);
});

Deno.test("a lean sign-off on a later page of steps reads as the outline's when the pages are read together (#429)", () => {
  const first = page("brief", "questions", "research", "outline");
  const later = page("outline_review", "plan_signoff.approve");
  const together = {
    items: [...first.items, ...later.items],
    nextCursor: null,
  };
  assertEquals(titleOfSignOff(together), "Approve the outline");
});
