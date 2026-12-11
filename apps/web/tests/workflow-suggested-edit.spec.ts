import { expect, type Page, type Route, test } from "@playwright/test";
import { definition, libraryFixture, uuid } from "./helpers/library-fixture.ts";
import { openDraftHistory } from "./helpers/workflow-dock.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { still, windowStill } from "./helpers/stills.ts";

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
  changed?: boolean;
  listFails?: boolean;
  openFails?: boolean;
  undoFails?: boolean;
  proposalVersion?: number;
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
    stepsChanged: options.changed ? ["implement"] : [],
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
  version: options.proposalVersion ?? 1,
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
    proposalVersion: 1,
  };
  const shown = (id: string, status: "proposed" | "applied" | "rejected") =>
    proposalBody(
      id,
      { ...options, proposalVersion: state.proposalVersion },
      status,
    );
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
            originKind: "person",
            originProposalId: null,
            originConversationId: null,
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
      options.listFails
        ? route.fulfill(problem(500, "INTERNAL_ERROR"))
        : route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [...open].map((id) => shown(id, "proposed")),
            nextCursor: null,
          }),
        }),
  );
  await page.route(
    (url) => /^\/v1\/workflow-edit-proposals\/[^/]+$/.test(url.pathname),
    (route) => {
      if (options.openFails) {
        return route.fulfill(problem(500, "INTERNAL_ERROR"));
      }
      const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(shown(id, "proposed")),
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
        state.proposalVersion = 2;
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
          shown(id, sent.decision === "approve" ? "applied" : "rejected"),
        ),
      });
    },
  );
  await page.route(
    (url) =>
      /^\/v1\/workflows\/[^/]+\/versions\/[^/]+\/undo$/.test(url.pathname),
    (route) => {
      undos.push({ ifMatch: route.request().headers()["if-match"] ?? null });
      if (options.undoFails) {
        return route.fulfill(problem(500, "INTERNAL_ERROR"));
      }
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
          originKind: "person",
          originProposalId: null,
          originConversationId: null,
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
const block = (page: Page, id: string) =>
  card(page, id).getByRole("button").first();
const apply = (page: Page) =>
  panel(page).getByRole("button", { name: "Apply to draft" });
const blocked = "This can't be applied. See the note above.";
const phone = () => test.info().project.name === "mobile";

test("a suggested change is read beside the draft, applied, and undone", async ({ page }) => {
  const { seen, decisions, undos } = await editor(page);
  await expect(page.getByText("Bakery suggested a change to this draft."))
    .toBeVisible();
  await still(page, "suggested-edit-notice");
  await beat(page);
  await review(page).click();
  if (phone()) {
    await expect(page.getByRole("dialog", { name: "Suggested change" }))
      .toBeVisible();
  } else {
    await expect(panel(page).getByRole("heading", { name: "Suggested change" }))
      .toBeFocused();
  }
  await expect(card(page, "brief")).toBeVisible();
  await expect(card(page, "review")).toBeVisible();
  await expect(card(page, "brief")).toContainText("New");
  await expect(card(page, "review")).toContainText("Removed");
  await expect(panel(page)).toContainText("Adds Write the task brief");
  await expect(panel(page)).toContainText("Removes Review");
  await expect(phone() ? card(page, "review") : block(page, "review"))
    .toHaveCSS("opacity", "0.6");
  await expect(panel(page).getByRole("link", { name: "Open conversation" }))
    .toBeVisible();
  await panel(page).getByRole("button", { name: "Write the task brief" })
    .click();
  if (!phone()) await expect(block(page, "brief")).toBeFocused();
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
  await expect(panel(page)).toBeHidden();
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

test("a draft that moved on says the suggestion is stale, hides the switch, and refuses on press", async ({ page }) => {
  const { decisions } = await editor(page, { baseDraftVersion: 5 });
  await review(page).click();
  const stale = "Your draft changed after this was suggested";
  await expect(panel(page).getByText(stale)).toBeVisible();
  await expect(panel(page).getByRole("radio", { name: "Current" }))
    .toHaveCount(0);
  await expect(panel(page).getByText("Current", { exact: true }))
    .toHaveCount(0);
  await expect(card(page, "brief")).toBeVisible();
  await expect(apply(page)).toBeEnabled();
  await apply(page).click();
  await expect(panel(page).getByRole("alert").filter({ hasText: stale }))
    .toBeFocused();
  await expect(panel(page).getByText(stale)).toHaveCount(1);
  await expect(panel(page).getByText(blocked)).toBeVisible();
  expect(decisions).toEqual([]);
  await still(page, "suggested-edit-stale");
  await panel(page).getByRole("button", { name: "Reject", exact: true })
    .click();
  expect(decisions.map((entry) => entry.decision)).toEqual(["reject"]);
});

test("unsaved edits make the suggestion unappliable until they are saved", async ({ page }) => {
  const { decisions } = await editor(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => /^\/v1\/workflows\/[^/]+\/versions\/[^/]+$/.test(url.pathname),
    async (route) => {
      if (route.request().method() === "GET") return route.fallback();
      await held;
      return route.fallback();
    },
  );
  await block(page, "implement").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await review(page).click();
  const edited = "You've edited the draft since this was suggested";
  await expect(panel(page).getByText(edited)).toBeVisible();
  await expect(apply(page)).toBeEnabled();
  await apply(page).click();
  await expect(panel(page).getByRole("alert").filter({ hasText: edited }))
    .toBeFocused();
  await expect(panel(page).getByText(edited)).toHaveCount(1);
  await expect(panel(page).getByText(blocked)).toBeVisible();
  expect(decisions).toEqual([]);
  await still(page, "suggested-edit-unsaved");
  release();
});

test("offline, Apply says so and sends nothing", async ({ page, context }) => {
  const { decisions } = await editor(page);
  await review(page).click();
  await expect(card(page, "brief")).toBeVisible();
  await context.setOffline(true);
  await apply(page).click();
  await expect(panel(page).getByRole("alert")).toContainText(
    "You're offline. Connect and try again.",
  );
  await expect(apply(page)).toBeEnabled();
  expect(decisions).toEqual([]);
  await still(page, "suggested-edit-offline");
});

test("a person refused on press is told to ask an Admin", async ({ page }) => {
  await editor(page, { decide: "forbidden" });
  await review(page).click();
  await apply(page).click();
  await expect(panel(page).getByRole("alert")).toContainText(
    "You can't change this workflow. Ask an Admin for access.",
  );
});

test("a suggestion that changed while open is read again with Review again", async ({ page }) => {
  const { decisions } = await editor(page, { decide: "moved" });
  await review(page).click();
  await apply(page).click();
  await expect(panel(page).getByRole("alert")).toContainText(
    "This suggestion changed while you were looking at it.",
  );
  await panel(page).getByRole("button", { name: "Review again" }).click();
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  expect(decisions).toHaveLength(1);
});

test("a list that fails says so and the editor keeps working", async ({ page }) => {
  await editor(page, { listFails: true });
  await expect(page.getByText("Bakery couldn't check for suggested changes."))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(card(page, "research")).toBeVisible();
});

test("a suggestion that fails to open can be tried again or closed", async ({ page }) => {
  await editor(page, { openFails: true });
  await review(page).click();
  await expect(panel(page).getByText("Bakery couldn't load this suggestion."))
    .toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Try again" }))
    .toBeVisible();
  await panel(page).getByRole("button", { name: "Close", exact: true })
    .click();
  await expect(panel(page)).toBeHidden();
});

test("an undo that fails says so and offers Undo again", async ({ page }) => {
  await editor(page, { undoFails: true });
  await review(page).click();
  await apply(page).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText("Bakery couldn't undo the suggestion."))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Undo", exact: true }))
    .toBeVisible();
});

test("a changed step is marked Changed and named in the list", async ({ page }) => {
  await editor(page, { changed: true });
  await review(page).click();
  await expect(card(page, "implement")).toContainText("Changed");
  await expect(panel(page)).toContainText("Changes Implement");
});

test("on a phone Review sits on its own line and the buttons stack full width", async ({ page }) => {
  test.skip(!phone(), "phone layout only");
  await editor(page);
  const notice = page.getByText("Bakery suggested a change to this draft.");
  const button = review(page);
  const text = (await notice.boundingBox())!;
  const at = (await button.boundingBox())!;
  expect(at.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
  await button.click();
  const boxes = await Promise.all(
    ["Apply to draft", "Reject", "Close"].map(async (name) =>
      (await panel(page).getByRole("button", { name, exact: true })
        .boundingBox())!
    ),
  );
  for (const one of boxes) expect(one.x).toBeCloseTo(boxes[0]!.x, 0);
  for (const one of boxes) expect(one.width).toBeCloseTo(boxes[0]!.width, 0);
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.height - 1);
  expect(boxes[2]!.y).toBeGreaterThan(boxes[1]!.y + boxes[1]!.height - 1);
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

test("History is not offered while a suggestion is open, and a History panel closes when Review opens", async ({ page }) => {
  await editor(page);
  const historyButton = page.getByRole("button", {
    name: "History",
    exact: true,
  });
  const more = page.getByRole("button", { name: "More", exact: true });
  await openDraftHistory(page);
  await expect(page.locator("#editor-draft-history"))
    .toBeVisible();
  if (phone()) {
    await page.keyboard.press("Escape");
    await expect(page.locator("#editor-draft-history")).toBeHidden();
  }
  await review(page).click();
  await expect(page.locator("#editor-draft-history")).toBeHidden();
  await expect(panel(page)).toBeVisible();
  if (phone()) return;
  await more.click();
  await expect(historyButton).toHaveCount(0);
  await page.keyboard.press("Escape");
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#editor-draft-history")).toBeHidden();
  await expect(panel(page)).toBeHidden();
});

test("on a phone View as code sits in More, History in the versions sheet, and no toolbar label wraps", async ({ page }) => {
  test.skip(!phone(), "phone layout only");
  await editor(page);
  await expect(
    page.getByRole("button", { name: "History", exact: true }),
  ).toHaveCount(0);
  for (const name of ["Publish", "More"]) {
    const box = (await page.getByRole("button", { name, exact: true })
      .boundingBox())!;
    expect(box.height).toBeLessThan(48);
  }
  await page.getByRole("button", { name: "More", exact: true }).click();
  const menu = page.locator('[data-ui-component="menu"]');
  await expect(menu.getByRole("button", { name: "History", exact: true }))
    .toHaveCount(0);
  await expect(menu.getByRole("button", { name: "View as code", exact: true }))
    .toBeVisible();
  await still(page, "suggested-edit-more-menu");
});

for (const width of [1440, 1024]) {
  test(`a suggestion is read in the panel at ${width}px`, async ({ page }) => {
    test.skip(phone(), "the phone shows the sheet in the test above");
    await page.setViewportSize({ width, height: 900 });
    await editor(page);
    await review(page).click();
    await expect(card(page, "brief")).toContainText("New");
    await expect(panel(page).getByRole("button", { name: "Hide panel" }))
      .toHaveCount(0);
    await windowStill(page, `editor-suggested-${width}`);
  });
}

test("a suggestion is read in the sheet on a phone", async ({ page }) => {
  test.skip(!phone(), "the panel and side sheet are covered at 1440 and 1024");
  await editor(page);
  await review(page).click();
  await expect(page.getByRole("dialog", { name: "Suggested change" }))
    .toBeVisible();
  await windowStill(page, "editor-suggested");
});
