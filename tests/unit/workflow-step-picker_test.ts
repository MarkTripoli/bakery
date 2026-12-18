import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import { pickerSections } from "../../apps/web/src/components/workflow/picker-sections.ts";
import {
  ACTION_FAMILY,
  PICKER_STEPS,
  STEP_FAMILIES,
} from "../../apps/web/src/pages/library/workflow-state.ts";

const items = [
  { id: "rpi.plan", title: "Plan", line: "Writes the plan", group: "agents" },
  { id: "delivery.merge", title: "Merge", line: "Merges it", group: "checks" },
  {
    id: "human.approval",
    title: "Approval",
    line: "A person says yes",
    group: "people",
  },
  {
    id: "people.tag",
    title: "Tag people",
    line: "Tells a person",
    group: "people",
  },
];
const groups = [
  { id: "agents", label: "Agents" },
  { id: "checks", label: "Checks" },
  { id: "people", label: "People" },
];
const ids = (sections: ReturnType<typeof pickerSections>) =>
  sections.map((section) => [section.id, section.items.map((item) => item.id)]);

test("with no search and no chip the suggested steps lead and are not repeated in their own group", () => {
  assertEquals(
    ids(
      pickerSections(
        items,
        groups,
        ["human.approval", "people.tag"],
        "",
        null,
        "Suggested",
      ),
    ),
    [
      ["suggested", ["human.approval", "people.tag"]],
      ["agents", ["rpi.plan"]],
      ["checks", ["delivery.merge"]],
    ],
  );
});

test("a search matches the title or the sentence and drops the suggested group", () => {
  assertEquals(
    ids(
      pickerSections(
        items,
        groups,
        ["human.approval"],
        "MERGE",
        null,
        "Suggested",
      ),
    ),
    [["checks", ["delivery.merge"]]],
  );
  assertEquals(
    ids(
      pickerSections(
        items,
        groups,
        ["human.approval"],
        "a person",
        null,
        "Suggested",
      ),
    ),
    [["people", ["human.approval", "people.tag"]]],
  );
});

test("a chip keeps only its own group", () => {
  assertEquals(
    ids(
      pickerSections(
        items,
        groups,
        ["human.approval"],
        "",
        "agents",
        "Suggested",
      ),
    ),
    [["agents", ["rpi.plan"]]],
  );
});

test("nothing matching leaves no sections", () => {
  assertEquals(pickerSections(items, groups, [], "zzz", null, "Suggested"), []);
});

test("every step the picker offers belongs to a family the picker shows", () => {
  for (const uses of PICKER_STEPS) {
    assertEquals(STEP_FAMILIES.includes(ACTION_FAMILY[uses]!), true, uses);
  }
});
