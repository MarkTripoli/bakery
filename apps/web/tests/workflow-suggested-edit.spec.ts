import { expect, type Page, type Route, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

test.use({
  video: process.env.BAKERY_EVIDENCE_VIDEO === "1" ? "on" : "off",
});

const WORKFLOW = definition(10, "Release train", { activeVersionId: null });
const EDIT = `/library/workflows/${WORKFLOW.id}/edit`;
const DRAFT_ID = uuid(1001);
const PROPOSAL_ID = uuid(7001);
const OTHER_ID = uuid(7002);
const BEFORE = [
  { id: "research", uses: "rpi.research" },
  { id: "implement", uses: "harness.implement" },
  { id: "review", uses: "review.independent" },
];
const AFTER = [
  { id: "research", uses: "rpi.research" },
  { id: "brief", uses: "task.brief" },
  { id: "implement", uses: "harness.implement" },
];

type Options = {
  baseDraftVersion?: number;
  errors?: { path: string; code: string; message: string }[];
  decide?: "decided" | "moved" | "forbidden";
  role?: "admin" | "developer";
  second?: boolean;
};

const spec = (steps: readonly { id: string; uses: string }[]) => ({
  kind: "fixed",
  workflow: { kind: "fixed" },
  steps,
});

const problem = (status: number, code: string, reason?: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "https://bakery.example/problems/test",
    title: code,
    detail: code,
    status,
    code,
    ...(reason === undefined ? {} : { reason }),
    retryable: false,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
});

const proposalBody = (
  id: string,
  options: Options,
  status: "proposed" | "applied" | "rejected",
) => ({
  id,
  workflowId: WORKFLOW.id,
  draftId: DRAFT_ID,
  baseDraftVersion: options.baseDraftVersion ?? 1,
  conversationId: uuid(9),
  turnId: null,
  definition: spec(AFTER),
  digest: "cd".repeat(32),
  changeSummary: {
    stepsAdded: ["brief"],
    stepsRemoved: ["review"],
    stepsChanged: [],
    requirementChanges: [],
    bindingChanges: [],
    workflowAgentsChanged: false,
    otherChanges: [],
    diagnostics: {
      valid: (options.errors ?? []).length === 0,
      errors: options.errors ?? [],
      warnings: [],
    },
  },
  status,
  proposedBy: uuid(2),
  decidedBy: status === "proposed" ? null : uuid(1),
  decidedAt: status === "proposed" ? null : "2026-02-02T10:00:00.000Z",
  appliedDraftVersion: status === "applied" ? 2 : null,
  createdAt: new Date(Date.now() - (id === OTHER_ID ? 5 : 2) * 3600_000)
    .toISOString(),
  updatedAt: "2026-02-02T10:00:00.000Z",
  version: 1,
});

async function editor(page: Page, options: Options = {}) {
  const seen = await libraryFixture(page, {
    role: options.role,
    workflows: [{ ...WORKFLOW }],
    versions: [{
      id: DRAFT_ID,
      workflowId: WORKFLOW.id,
      revision: 1,
      status: "draft",
      steps: [...BEFORE],
    }],
  });
  const state = {
    steps: BEFORE as readonly { id: string; uses: string }[],
    version: 1,
  };
  const decisions: { id: string; decision: unknown; ifMatch: string | null }[] =
    [];
  const undos: { ifMatch: string | null }[] = [];
  const open = new Set([PROPOSAL_ID, ...(options.second ? [OTHER_ID] : [])]);
  await page.route(
    (url) => /^\/v1\/workflows\/[^/]+\/versions$/.test(url.pathname),
    (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [{
            id: DRAFT_ID,
            workflowId: WORKFLOW.id,
            revision: 1,
            sourceYaml: "kind: fixed\nsteps: []\n",
            normalizedSpec: spec(state.steps),
            digest: "01".repeat(32),
            status: "draft",
            createdBy: uuid(1),
            createdAt: "2026-02-01T10:00:00.000Z",
            updatedAt: "2026-02-01T10:00:00.000Z",
            version: state.version,
            starts: [],
          }],
          nextCursor: null,
        }),
      });
    },
  );
  await page.route(
    (url) => /^\/v1\/workflows\/[^/]+\/edit-proposals$/.test(url.pathname),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [...open].map((id) => proposalBody(id, options, "proposed")),
          nextCursor: null,
        }),
      }),
  );
  await page.route(
    (url) => /^\/v1\/workflow-edit-proposals\/[^/]+$/.test(url.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(proposalBody(id, options, "proposed")),
      });
    },
  );
  await page.route(
    (url) =>
      /^\/v1\/workflow-edit-proposals\/[^/]+\/decisions$/.test(url.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/")[3]!;
      const sent = route.request().postDataJSON() as { decision: unknown };
      decisions.push({
        id,
        decision: sent.decision,
        ifMatch: route.request().headers()["if-match"] ?? null,
      });
      if (options.decide === "decided") {
        return route.fulfill(
          problem(409, "STATE_CONFLICT", "workflow_edit_proposal_decided"),
        );
      }
      if (options.decide === "moved") {
        return route.fulfill(problem(412, "PRECONDITION_FAILED"));
      }
      if (options.decide === "forbidden") {
        return route.fulfill(problem(403, "AUTH_FORBIDDEN"));
      }
      open.delete(id);
      if (sent.decision === "approve") {
        state.steps = AFTER;
        state.version = 2;
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          proposalBody(
            id,
            options,
            sent.decision === "approve" ? "applied" : "rejected",
          ),
        ),
      });
    },
  );
  await page.route(
    (url) =>
      /^\/v1\/workflows\/[^/]+\/versions\/[^/]+\/undo$/.test(url.pathname),
    (route) => {
      undos.push({ ifMatch: route.request().headers()["if-match"] ?? null });
      state.steps = BEFORE;
      state.version = 3;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: DRAFT_ID,
          workflowId: WORKFLOW.id,
          revision: 1,
          sourceYaml: "kind: fixed\nsteps: []\n",
          normalizedSpec: spec(BEFORE),
          digest: "01".repeat(32),
          status: "draft",
          createdBy: uuid(1),
          createdAt: "2026-02-01T10:00:00.000Z",
          updatedAt: "2026-02-01T10:00:00.000Z",
          version: 3,
          starts: [],
        }),
      });
    },
  );
  await page.goto(EDIT);
  await expect(page.locator("[data-card='research']")).toBeVisible();
  return { seen, decisions, undos };
}

const beat = (page: Page) =>
  process.env.BAKERY_EVIDENCE_VIDEO === "1"
    ? page.waitForTimeout(1500)
    : Promise.resolve();
const card = (page: Page, id: string) => page.locator(`[data-card='${id}']`);
const review = (page: Page) =>
  page.getByRole("button", { name: "Review", exact: true });
const panel = (page: Page) => page.locator("#editor-step-panel");

test("a suggested change is read beside the draft, applied, and undone", async ({ page }) => {
  const { seen, decisions, undos } = await editor(page);
  await expect(page.getByText("Bakery suggested a change to this draft."))
    .toBeVisible();
  await still(page, "suggested-edit-notice");
  await beat(page);
  await review(page).click();
  await expect(panel(page).getByRole("heading", { name: "Suggested change" }))
    .toBeFocused();
  await expect(card(page, "brief")).toBeVisible();
  await expect(card(page, "review")).toBeVisible();
  await expect(card(page, "brief")).toContainText("New");
  await expect(card(page, "review")).toContainText("Removed");
  await expect(panel(page)).toContainText("Adds Write the task brief.");
  await expect(panel(page)).toContainText("Removes Review.");
  await expect(panel(page).getByText("Previewing a suggestion."))
    .toBeVisible();
  await still(page, "suggested-edit-review");
  await beat(page);
  await panel(page).getByText("Current", { exact: true }).click();
  await expect(card(page, "brief")).toHaveCount(0);
  await expect(card(page, "review")).toBeVisible();
  await beat(page);
  await panel(page).getByText("Suggested", { exact: true }).click();
  await expect(card(page, "brief")).toBeVisible();
  await beat(page);
  await panel(page).getByRole("button", { name: "Apply to draft" }).click();
  await expect(page.getByText("Suggestion applied to your draft."))
    .toBeVisible();
  expect(decisions).toEqual([{
    id: PROPOSAL_ID,
    decision: "approve",
    ifMatch: expect.stringContaining("1"),
  }]);
  await expect(card(page, "brief")).toBeVisible();
  await expect(card(page, "review")).toHaveCount(0);
  await still(page, "suggested-edit-applied");
  await beat(page);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Suggestion undone.")).toBeVisible();
  expect(undos).toHaveLength(1);
  await expect(card(page, "review")).toBeVisible();
  await expect(card(page, "brief")).toHaveCount(0);
  await beat(page);
  expect(seen.draftSaves).toHaveLength(0);
});

test("Escape closes the review and returns to Review; Reject leaves the draft alone", async ({ page }) => {
  const { decisions } = await editor(page);
  await review(page).click();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(review(page)).toBeFocused();
  await expect(card(page, "brief")).toHaveCount(0);
  await review(page).click();
  await panel(page).getByRole("button", { name: "Reject", exact: true })
    .click();
  await expect(page.getByText("Suggestion rejected. Your draft didn't change."))
    .toBeVisible();
  expect(decisions.map((entry) => entry.decision)).toEqual(["reject"]);
  await expect(card(page, "review")).toBeVisible();
  await expect(card(page, "brief")).toHaveCount(0);
});

test("two suggestions are stepped through with Previous and Next", async ({ page }) => {
  await editor(page, { second: true });
  await expect(page.getByText("Bakery suggested 2 changes to this draft."))
    .toBeVisible();
  await review(page).click();
  await expect(panel(page).getByText("1 of 2")).toBeVisible();
  await panel(page).getByRole("button", { name: "Next" }).click();
  await expect(panel(page).getByText("2 of 2")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Next" }))
    .toBeDisabled();
  await still(page, "suggested-edit-two");
});

test("a draft that moved on says the suggestion is stale and cannot be applied", async ({ page }) => {
  const { decisions } = await editor(page, { baseDraftVersion: 5 });
  await review(page).click();
  await expect(
    panel(page).getByText("Your draft changed after this was suggested"),
  )
    .toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Apply to draft" }))
    .toBeDisabled();
  await still(page, "suggested-edit-stale");
  await panel(page).getByRole("button", { name: "Reject", exact: true })
    .click();
  expect(decisions.map((entry) => entry.decision)).toEqual(["reject"]);
});

test("a suggestion someone else decided says so", async ({ page }) => {
  await editor(page, { decide: "decided" });
  await review(page).click();
  await panel(page).getByRole("button", { name: "Apply to draft" }).click();
  await expect(
    page.getByText("Someone already applied or rejected this suggestion."),
  ).toBeVisible();
  await still(page, "suggested-edit-decided");
});

test("a suggestion with problems says what they are before it is applied", async ({ page }) => {
  await editor(page, {
    errors: [{
      path: "/steps/1/uses",
      code: "action_unknown",
      message: "The action is not registered.",
    }],
  });
  await review(page).click();
  await expect(panel(page).getByText("This suggestion has 1 problem."))
    .toBeVisible();
  await expect(panel(page).getByText("The action is not registered."))
    .toBeVisible();
  await still(page, "suggested-edit-problems");
});

test("a person who cannot edit reads the suggestion but cannot decide it", async ({ page }) => {
  await editor(page, { role: "developer" });
  await review(page).click();
  await expect(panel(page).getByText("Only people who can edit this workflow"))
    .toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Apply to draft" }))
    .toHaveCount(0);
});
