import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

type Choice = {
  agentId: string;
  name: string;
  state: string;
  model: string | null;
  answersChat: boolean;
};
type Defaults = {
  writer: Choice | null;
  reviewer: Choice | null;
  answering: Choice | null;
  answerer?: Choice | null;
  version: number;
};
const withAnswerer = (defaults: Defaults): Defaults => ({
  answerer: defaults.answering ?? defaults.writer,
  ...defaults,
});

const agent = (
  suffix: string,
  name: string,
  state = "ready",
  answersChat = true,
): Choice => ({
  agentId: `00000000-0000-4000-8000-0000000004${suffix}`,
  name,
  state,
  model: state === "ready" ? "gpt-6.2-sol" : null,
  answersChat,
});
const writer = agent("01", "Drafting agent");
const reviewer = agent("02", "Editing agent");
const turnedOff = agent("03", "Old drafter", "turned_off");
const unpaid = agent("04", "Unpaid agent", "cannot_run_model");
const AGENTS = [reviewer, unpaid, writer, turnedOff];
const NOTHING: Defaults = {
  writer: null,
  reviewer: null,
  answering: null,
  version: 0,
};

type Put = { ifMatch: string | undefined; body: unknown };

async function mockDefaults(
  page: Page,
  options: {
    saved?: Defaults;
    agents?: Choice[];
    putReply?: (route: Route, replace: (next: Defaults) => void) => unknown;
  } = {},
): Promise<Put[]> {
  let saved = options.saved ?? NOTHING;
  const agents = options.agents ?? AGENTS;
  const find = (id: string | null) =>
    agents.find((item) => item.agentId === id) ?? null;
  const puts: Put[] = [];
  await page.route(
    "**/v1/agent-defaults/options*",
    (route) => route.fulfill({ json: { items: agents, nextCursor: null } }),
  );
  await page.route("**/v1/agent-defaults", (route) => {
    if (route.request().method() !== "PUT") {
      return route.fulfill({ json: withAnswerer(saved) });
    }
    const body = route.request().postDataJSON() as {
      writerAgentId: string | null;
      reviewerAgentId: string | null;
      answeringAgentId: string | null;
    };
    puts.push({ ifMatch: route.request().headers()["if-match"], body });
    if (options.putReply) {
      return options.putReply(route, (next) => saved = next);
    }
    saved = {
      writer: find(body.writerAgentId),
      reviewer: find(body.reviewerAgentId),
      answering: find(body.answeringAgentId),
      version: saved.version + 1,
    };
    return route.fulfill({ json: withAnswerer(saved) });
  });
  return puts;
}

const mockRole = (page: Page, role: "developer" | "guest") =>
  page.route("**/v1/organizations", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: {
        items: [{
          id: MOCK_ORGANIZATION_ID,
          name: "Fixture Org",
          slug: "fixture-org",
          logo: null,
          defaultLocale: null,
          metadata: {},
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
          role,
        }],
        nextCursor: null,
      },
    });
  });

const open = (page: Page) => page.goto("/settings/organization/default-agents");
const writing = (page: Page) =>
  page.getByRole("combobox", { name: "Writing agent" });
const reviewing = (page: Page) =>
  page.getByRole("combobox", { name: "Reviewing agent" });
const answering = (page: Page) =>
  page.getByRole("combobox", { name: "Answering agent" });
const save = (page: Page) =>
  page.getByRole("button", { name: "Save", exact: true });

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
});

test("an administrator chooses the writing and reviewing agents (#442)", async ({ page }) => {
  const puts = await mockDefaults(page);
  await open(page);
  await expect(page.getByRole("heading", { name: "Default agents" }))
    .toBeVisible();
  for (
    const name of [
      "Old drafter (turned off)",
      "Unpaid agent (can't pay for its model)",
    ]
  ) {
    await expect(writing(page).getByRole("option", { name })).toBeDisabled();
  }
  await expect(save(page)).toBeDisabled();
  await writing(page).selectOption(writer.agentId);
  await reviewing(page).selectOption(reviewer.agentId);
  await answering(page).selectOption(reviewer.agentId);
  await save(page).click();
  await expect(page.getByText("Default agents saved.")).toBeVisible();
  await expect(save(page)).toBeDisabled();
  expect(puts).toEqual([{
    ifMatch: undefined,
    body: {
      writerAgentId: writer.agentId,
      reviewerAgentId: reviewer.agentId,
      answeringAgentId: reviewer.agentId,
    },
  }]);
  await page.mouse.move(5, 5);
  await still(page, "default-agents-saved");
  const axe = await new AxeBuilder({ page }).include("main").analyze();
  expect(axe.violations).toEqual([]);
  await page.reload();
  await expect(writing(page)).toHaveValue(writer.agentId);
  await expect(reviewing(page)).toHaveValue(reviewer.agentId);
  await expect(answering(page)).toHaveValue(reviewer.agentId);
});

test("a change made by someone else shows their values and says so (#442)", async ({ page }) => {
  const puts = await mockDefaults(page, {
    saved: { writer, reviewer: null, answering: null, version: 1 },
    putReply: (route, replace) => {
      replace({ writer, reviewer, answering: null, version: 2 });
      return route.fulfill({
        status: 412,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "VERSION_CONFLICT",
          status: 412,
          code: "VERSION_CONFLICT",
          detail: "The server refused the request.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      });
    },
  });
  await open(page);
  await writing(page).selectOption("");
  await save(page).click();
  await expect(
    page.getByText(
      "Default agents were changed by someone else. Their values are shown; make your change again.",
    ),
  ).toBeVisible();
  await expect(writing(page)).toHaveValue(writer.agentId);
  await expect(reviewing(page)).toHaveValue(reviewer.agentId);
  expect(puts[0]?.ifMatch).toBeDefined();
});

test("a chosen agent that cannot be used says why (#442)", async ({ page }) => {
  await mockDefaults(page, {
    saved: {
      writer: unpaid,
      reviewer: turnedOff,
      answering: turnedOff,
      version: 3,
    },
  });
  await open(page);
  await expect(writing(page)).toHaveAccessibleDescription(
    /Unpaid agent has no way to pay for its model/,
  );
  await expect(reviewing(page)).toHaveAccessibleDescription(
    /Old drafter is turned off/,
  );
  await expect(answering(page)).toHaveAccessibleDescription(
    /Old drafter is turned off, so chat questions can't be answered\./,
  );
  await still(page, "default-agents-unusable");
});

test("a Codex agent can write but is not offered to answer chat", async ({ page }) => {
  const codex = agent("05", "Codex agent", "ready", false);
  await mockDefaults(page, { agents: [...AGENTS, codex] });
  await open(page);
  await expect(
    writing(page).getByRole("option", { name: "Codex agent · gpt-6.2-sol" }),
  ).toBeAttached();
  await expect(answering(page).getByRole("option", { name: /Codex agent/ }))
    .toHaveCount(0);
});

test("a saved Codex answering agent says to choose a Claude Code agent", async ({ page }) => {
  const codex = agent("05", "Codex agent", "ready", false);
  await mockDefaults(page, {
    agents: [...AGENTS, codex],
    saved: { writer, reviewer: null, answering: codex, version: 2 },
  });
  await open(page);
  await expect(answering(page)).toHaveValue(codex.agentId);
  await expect(answering(page)).toHaveAccessibleDescription(
    /Codex agent can't answer chat questions\. Choose a Claude Code agent\./,
  );
});

test("a new organization shows the answering agent as not chosen", async ({ page }) => {
  await mockDefaults(page);
  await open(page);
  await expect(answering(page)).toHaveValue("");
  await expect(answering(page).getByRole("option", { name: "Not chosen" }))
    .toBeAttached();
  await still(page, "default-agents-new-organization");
});

test("while none is chosen the page says which agent answers meanwhile", async ({ page }) => {
  await mockDefaults(page, {
    saved: { writer, reviewer: null, answering: null, version: 1 },
  });
  await open(page);
  await expect(answering(page)).toHaveValue("");
  await expect(answering(page)).toHaveAccessibleDescription(
    /Until you choose one, Drafting agent answers\./,
  );
  await expect(
    answering(page).getByRole("option", {
      name: "Editing agent · gpt-6.2-sol",
    }),
  )
    .toBeAttached();
  await still(page, "default-agents-answering-meanwhile");
});

test("a developer reads the defaults and cannot change them (#442)", async ({ page }) => {
  await mockDefaults(page, {
    saved: { writer, reviewer: null, answering: null, version: 1 },
  });
  await mockRole(page, "developer");
  await open(page);
  const shown = page.getByTestId("default-agents-readonly");
  await expect(shown).toContainText("Drafting agent");
  await expect(shown).toContainText("Not chosen");
  await expect(
    page.getByText("Only an organization administrator can change these."),
  ).toBeVisible();
  await expect(writing(page)).toHaveCount(0);
  await expect(save(page)).toHaveCount(0);
  await still(page, "default-agents-read-only");
});

test("a guest is told who can see the defaults, with nothing to retry (#442)", async ({ page }) => {
  await mockRole(page, "guest");
  await page.route(
    "**/v1/agent-defaults**",
    (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "NOT_FOUND",
          status: 404,
          code: "NOT_FOUND",
          detail: "The server refused the request.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      }),
  );
  await open(page);
  const refused = page.getByTestId("default-agents-forbidden");
  await expect(refused).toContainText(
    "You don’t have access to Default agents",
  );
  await expect(refused).toContainText(
    "Your role in this organization doesn’t include it. Ask an organization administrator if you need it.",
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    refused.getByRole("link", { name: "Back to personal settings" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await still(page, "default-agents-forbidden");
});

test("with no agent turned on the page leads to Machines (#442)", async ({ page }) => {
  await mockDefaults(page, { agents: [turnedOff] });
  await open(page);
  await expect(
    page.getByText("No agent is turned on in this organization yet."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Machines" }))
    .toHaveAttribute("href", "/machines");
  await expect(writing(page)).toHaveCount(0);
  await still(page, "default-agents-none");
});

test("Settings shows the default agent beside the model it runs on", async ({ page }) => {
  await mockDefaults(page, {
    saved: { writer, reviewer: null, answering: null, version: 1 },
  });
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: "admin",
          capabilities: ["task:read"],
        },
      }),
  );
  await page.goto("/settings");
  const row = page.getByRole("link", { name: /^Agents/ });
  await expect(row).toContainText("Drafting agent · gpt-6.2-sol");
  await page.mouse.move(5, 5);
  await still(page, "settings-default-agent-model");
});
