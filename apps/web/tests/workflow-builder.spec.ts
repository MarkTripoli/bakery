import { expect, type Page, test } from "@playwright/test";
import {
  definition,
  libraryFixture,
  uuid,
  type VersionRow,
} from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const WORKFLOW = definition(10, "Release train", { activeVersionId: null });
const BUILD = `/library/workflows/${WORKFLOW.id}/edit?build=true`;

type SentStep = { id: string; uses?: string; with?: Record<string, string> };
type SentRun = { definition: { steps: SentStep[] } };

const APPROVAL_FIELDS = [
  {
    path: [],
    type: "object",
    itemType: null,
    required: true,
    nullable: false,
    allowedValues: null,
    sensitive: false,
  },
  {
    path: ["decision"],
    type: "string",
    itemType: null,
    required: true,
    nullable: false,
    allowedValues: ["approve", "request_changes", "reject"],
    sensitive: false,
  },
  {
    path: ["note"],
    type: "string",
    itemType: null,
    required: false,
    nullable: true,
    allowedValues: null,
    sensitive: false,
  },
];

const APPROVED = {
  decision: "approve",
  decidedBy: uuid(1),
  decidedAt: "2026-12-22T09:00:00Z",
  approvalId: uuid(2),
};

function testRunAnswer(sent: SentRun) {
  const steps = sent.definition.steps;
  const first = steps[0];
  const walked = first === undefined ? [] : [{
    key: first.id,
    stepId: first.id,
    kind: "action",
    uses: first.uses ?? null,
    input: first.with ?? {},
    output: APPROVED,
    outputSource: "generated",
  }];
  const stopsAtSecond = steps.length > 1;
  return {
    outcome: stopsAtSecond ? "failed" : "finished",
    validation: {
      valid: true,
      errors: [],
      warnings: [],
      normalizedDigest: "a".repeat(64),
    },
    declaredOutputs: steps.map((step) => ({
      stepId: step.id,
      kind: "action",
      uses: step.uses ?? null,
      fields: APPROVAL_FIELDS,
    })),
    steps: walked,
    stoppedAt: stopsAtSecond ? steps[1]?.id ?? null : null,
    engineError: null,
    sampleErrors: [],
  };
}

async function openBuilder(
  page: Page,
  options: { steps?: VersionRow["steps"]; failFirstRun?: boolean } = {},
) {
  await libraryFixture(page, {
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: uuid(1001),
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: options.steps ?? [],
    }],
  });
  const sent: SentRun[] = [];
  await page.route(
    (url) => url.pathname === "/v1/workflow-test-runs",
    (route) => {
      const body = route.request().postDataJSON() as SentRun;
      sent.push(body);
      const runs = sent.filter((one) => one.definition.steps.length > 1);
      if (
        options.failFirstRun === true && runs.length === 1 &&
        body.definition.steps.length > 1
      ) {
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "about:blank",
            title: "INTERNAL_ERROR",
            detail: "INTERNAL_ERROR",
            status: 500,
            code: "INTERNAL_ERROR",
            retryable: true,
            requestId: crypto.randomUUID(),
            traceId: crypto.randomUUID(),
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(testRunAnswer(body)),
      });
    },
  );
  await page.goto(BUILD);
  return { sent };
}

const card = (page: Page, id: string) =>
  page.locator(`[data-builder-step='${id}']`);

async function addApproval(page: Page, id: string, prompt?: string) {
  await page.getByTestId("builder-add-step").click();
  await page.locator("[data-pick-step='human.approval']").click();
  await expect(card(page, id)).toBeVisible();
  const field = page.locator(`#builder-field-${id}-prompt`);
  await expect(field).toBeFocused();
  if (prompt !== undefined) await field.fill(prompt);
}

async function buildTwoStepDraft(page: Page) {
  await page.getByTestId("builder-choose-trigger").click();
  await page.locator("[data-pick-step='hand']").click();
  await expect(page.locator("[data-builder-trigger='hand']")).toContainText(
    "When someone starts it by hand",
  );
  await addApproval(page, "approve", "Ship it?");
  await expect(card(page, "approve").locator("[data-sentence]")).toHaveText(
    "Ask the workflow's owner: Ship it?",
  );
  await addApproval(page, "approve_2");
  await expect(card(page, "approve_2").locator("[data-chip='prompt']"))
    .toHaveText("add a question");
  await page.getByTestId("builder-pick-field").click();
  const offered = page.locator("[data-pick-from='approve']");
  await expect(offered.locator("[data-pick-field]")).toHaveCount(2);
  await expect(offered.locator("[data-pick-field='decision']")).toContainText(
    "One of: approve, request_changes, reject",
  );
  await offered.locator("[data-pick-field='decision']").click();
  await expect(card(page, "approve_2").locator("[data-chip='prompt']"))
    .toHaveText("Step 1 › decision");
  await expect(
    page.locator("[data-panel-step='approve_2'] [data-reference]"),
  ).toHaveText("Step 1 › decision");
}

function wordsBrokenAcrossLines(heading: HTMLElement): string[] {
  const broken: string[] = [];
  const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    let offset = 0;
    for (const piece of (node.textContent ?? "").split(/(\s+)/)) {
      if (piece.trim() !== "") {
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + piece.length);
        const lineTops = new Set(
          [...range.getClientRects()].map((rect) => Math.round(rect.top)),
        );
        if (lineTops.size > 1) broken.push(piece);
      }
      offset += piece.length;
    }
  }
  return broken;
}

test("an empty builder asks what starts the workflow and cannot test-run yet", async ({ page }) => {
  await openBuilder(page);
  await expect(page.getByTestId("builder-eyebrow")).toHaveText("Builder");
  await expect(page.locator("[data-builder-trigger='empty']")).toContainText(
    "What starts this workflow?",
  );
  await expect(page.getByTestId("builder-add-step")).toHaveCount(0);
  await expect(
    page.getByTestId("builder-test-run-empty").getByRole("button"),
  ).toBeDisabled();
  await expect(page.locator("[data-panel='empty']")).toHaveText(
    "Select a step to change its settings.",
  );
  await still(page, "workflow-builder-empty");
});

test(
  "on a phone the builder title keeps its words whole and the actions sit below it",
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "the phone header layout");
    await openBuilder(page);
    const title = page.locator("[data-ui-region='builder-head'] h1");
    await expect(title).toHaveText(WORKFLOW.name);
    const actions = page.locator(
      "[data-ui-region='builder-head'] [data-slot='page-header-actions']",
    );
    await expect(actions.getByRole("link", { name: "Open in the editor" }))
      .toBeVisible();
    expect(await title.evaluate(wordsBrokenAcrossLines)).toEqual([]);
    const titleBottom = await title.evaluate((heading) =>
      heading.getBoundingClientRect().bottom
    );
    const actionsTop = await actions.evaluate((row) =>
      row.getBoundingClientRect().top
    );
    expect(actionsTop).toBeGreaterThanOrEqual(titleBottom);
  },
);

test("a two-step draft reads a field of the first step and its test run shows each result inline", async ({ page }) => {
  const { sent } = await openBuilder(page);
  await buildTwoStepDraft(page);
  await still(page, "workflow-builder-two-step-draft");

  await page.getByTestId("builder-test-run").click();
  await expect(card(page, "approve").locator("[data-status]")).toHaveAttribute(
    "data-status",
    "passed",
  );
  await expect(card(page, "approve_2").locator("[data-status]"))
    .toHaveAttribute("data-status", "failed");
  await expect(card(page, "approve").locator("[data-step-output]"))
    .toContainText('"decision": "approve"');
  await expect(card(page, "approve_2").locator("[data-step-outcome]"))
    .toContainText("This step failed, so the run stopped here.");
  await expect(page.locator("[data-run-notice='failed']")).toContainText(
    "Test run stopped. 1 step passed, 1 failed.",
  );
  const run = sent.filter((one) => one.definition.steps.length === 2).at(-1);
  expect(run?.definition.steps).toEqual([
    { id: "approve", uses: "human.approval", with: { prompt: "Ship it?" } },
    {
      id: "approve_2",
      uses: "human.approval",
      with: { prompt: "$step.approve.decision" },
    },
  ]);
  await still(page, "workflow-builder-test-run");

  await page.locator("[data-select-step='approve']").click();
  await page.locator("#builder-field-approve-prompt").fill("Ship it now?");
  await expect(page.locator("[data-run-notice='stale']")).toBeVisible();
  await expect(card(page, "approve").locator("[data-status]")).toHaveCount(0);
});

test("a test run that cannot start says so and runs again on request", async ({ page }) => {
  await openBuilder(page, { failFirstRun: true });
  await buildTwoStepDraft(page);
  await page.getByTestId("builder-test-run").click();
  const failed = page.locator("[data-run-notice='error']");
  await expect(failed).toContainText(
    "The test run could not start. Check your connection and try again.",
  );
  await failed.getByRole("button", { name: "Run again" }).click();
  await expect(page.locator("[data-run-notice='failed']")).toBeVisible();
});

test("a workflow written with steps the builder does not edit opens in the editor instead", async ({ page }) => {
  await openBuilder(page, {
    steps: [{ id: "review", uses: "review.independent", needs: ["brief"] }],
  });
  await expect(page.locator("[data-state='unsupported']")).toContainText(
    "The builder cannot show this workflow yet",
  );
  await expect(page.getByRole("link", { name: "Open in the editor" }))
    .toHaveAttribute("href", `/library/workflows/${WORKFLOW.id}/edit`);
});
