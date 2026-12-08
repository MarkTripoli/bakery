import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import type { ActionContext } from "../../packages/contracts/src/action-registry.ts";
import { WORKFLOW_PRESETS } from "../../packages/contracts/src/workflow-presets.ts";
import {
  createWorkflowPresetHandlers,
  presetNeedsRepository,
  presetOutput,
} from "../../apps/server/src/modules/work/workflow-presets.ts";

const CHOICE_WORDS = [
  "default",
  "required",
  "preselect",
  "selected",
  "recommend",
];
const BUDGET_KEY = "defaultBudgetLimitUsd";

const choiceKeys = (value: object) =>
  Object.keys(value).filter((key) =>
    key !== BUDGET_KEY &&
    CHOICE_WORDS.some((word) => key.toLowerCase().includes(word))
  );

test("no built-in workflow is marked default, required, selected or recommended: a person picks one or none", () => {
  assert(WORKFLOW_PRESETS.length > 0);
  for (const preset of WORKFLOW_PRESETS) {
    assertEquals(choiceKeys(preset), [], preset.id);
    assertEquals(
      choiceKeys(presetOutput(preset, [], null, false)),
      [],
      preset.id,
    );
    assertEquals(choiceKeys(preset.spec), [], preset.id);
  }
});

test("the list answers an empty page when every built-in is removed", async () => {
  const handlers = createWorkflowPresetHandlers({ presets: [] });
  const context = {
    transaction: {},
    authority: { organizationId: "org", subject: { principalId: "person" } },
  } as unknown as ActionContext;
  assertEquals(await handlers.workflowPresetsList(context, {}), {
    items: [],
    nextCursor: null,
  });
});

test("without a repository, a built-in that needs one is listed with no verdict and no database read (#442)", async () => {
  const needingOne = WORKFLOW_PRESETS.filter(presetNeedsRepository);
  assertEquals(
    WORKFLOW_PRESETS.filter((preset) => !presetNeedsRepository(preset)).map((
      preset,
    ) => preset.id),
    ["content-factory", "video-factory"],
  );
  const handlers = createWorkflowPresetHandlers({ presets: needingOne });
  const context = {
    transaction: {},
    authority: { organizationId: "org", subject: { principalId: "person" } },
  } as unknown as ActionContext;
  const page = await handlers.workflowPresetsList(context, {});
  const items: unknown = Reflect.get(Object(page), "items");
  assert(Array.isArray(items));
  assertEquals(
    items.map((item) => Reflect.get(Object(item), "id")),
    needingOne.map((preset) => preset.id),
  );
  for (const item of items) {
    assertEquals(Reflect.get(Object(item), "availability"), null);
  }
  assertEquals(Reflect.get(Object(page), "nextCursor"), null);
});

test("the check catches a marker field when one is added, and ignores the budget key", () => {
  assertEquals(
    choiceKeys({
      id: "x",
      isDefault: true,
      preselected: true,
      requiredForAll: true,
      defaultBudgetLimitUsd: "1",
    }),
    ["isDefault", "preselected", "requiredForAll"],
  );
});
