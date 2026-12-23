import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mockAuthenticatedSession } from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { firstRender } from "./helpers/first-render.ts";
import { quietTaskReads } from "./helpers/quiet-task-reads.ts";
import { still } from "./helpers/stills.ts";

registerPageHealth(test);

const organizationId = "00000000-0000-4000-8000-000000000003";
const principalId = "00000000-0000-4000-8000-000000000001";
const conversationId = "00000000-0000-4000-8000-000000000008";
const taskId = "00000000-0000-4000-8000-000000000012";

const task = {
  id: taskId,
  applicationId: null,
  repositoryId: null,
  conversationId,
  parentTaskId: null,
  title: "Tidy the onboarding copy",
  description: "Make the first-run copy shorter.",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: principalId,
  currentRunId: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: null,
  planningOnly: false,
};

type Availability = Readonly<{
  reason: string | null;
  detail: string | null;
  nextAction: string | null;
}>;

const AVAILABLE: Availability = {
  reason: null,
  detail: null,
  nextAction: null,
};

const model = (
  name: string,
  availability: Availability = AVAILABLE,
  harness = "claude_code",
  provider = "anthropic",
) => ({
  harness,
  provider,
  model: name,
  availability: availability.reason === null ? "available" : "unavailable",
  ...availability,
});

const SIGNED_OUT: Availability = {
  reason: "signed_out",
  detail:
    "The coding agent or its account is signed out on every machine with this model. Sign in again on the machine.",
  nextAction: "sign_in",
};
const CHAT_UNSUPPORTED: Availability = {
  reason: "chat_unsupported",
  detail: "Chat runs only on Claude Code models. Choose a Claude Code model.",
  nextAction: "choose_another_model",
};
const SIGNED_OUT_REASON =
  "Signed out on every machine with this model. Sign in again on the machine.";
const EMPTY_LINE =
  "No messages yet. Say what you want done, or ask the agent to plan it.";

const MODELS = [
  model("claude-haiku-5-5"),
  model("claude-opus-5-5"),
  model("claude-sonnet-5-5", SIGNED_OUT),
  model("gpt-5", CHAT_UNSUPPORTED, "pi", "openai"),
];

type World = {
  models: ReturnType<typeof model>[];
  selectedModel: string | null;
  modelsReply?: (route: Route) => Promise<void> | void;
  sent: Record<string, unknown>[];
};

const page_ = <T>(items: T[]) => ({ items, nextCursor: null });

async function mockWorld(page: Page, world: World) {
  await quietTaskReads(page);
  await page.route(
    "**/v1/spend-settings",
    (route) => route.fulfill({ json: { enforceLimits: false, version: 1 } }),
  );
  await page.route(
    `**/v1/organizations/${organizationId}/effective-access`,
    (route) =>
      route.fulfill({
        json: { organizationId, role: "developer", capabilities: [] },
      }),
  );
  await page.route(
    `**/v1/tasks/${taskId}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    `**/v1/tasks/${taskId}/references`,
    (route) => route.fulfill({ json: { items: [] } }),
  );
  await page.route(
    `**/v1/tasks/${taskId}/models`,
    (route) =>
      world.modelsReply ? world.modelsReply(route) : route.fulfill({
        json: { items: world.models, selectedModel: world.selectedModel },
      }),
  );
  await page.route(
    `**/v1/conversations/${conversationId}/messages*`,
    (route) => {
      const request = route.request();
      if (request.method() !== "POST") {
        return route.fulfill({ json: page_([]) });
      }
      const body = request.postDataJSON() as Record<string, unknown>;
      world.sent.push(body);
      if (typeof body.model === "string") world.selectedModel = body.model;
      return route.fulfill({
        status: 201,
        json: {
          id: `00000000-0000-4000-8000-0000000001${
            String(world.sent.length).padStart(2, "0")
          }`,
          conversationId,
          authorId: principalId,
          agentSessionId: null,
          messageType: "user",
          body: body.body,
          clientMessageId: body.clientMessageId,
          replyToId: null,
          createdAt: "2026-01-01T10:00:00.000Z",
          updatedAt: "2026-01-01T10:00:00.000Z",
          version: 1,
          sequence: String(world.sent.length),
          intent: body.intent,
          commentContext: null,
          reasoning: null,
          reasoningDurationMs: null,
        },
      });
    },
  );
  await page.route(
    "**/v1/coordination-plans*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route(
    "**/v1/workflow-presets*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route("**/v1/sync*", (route) =>
    route.fulfill({
      json: {
        resourceState: {},
        highwater: "0",
        events: [],
        nextCursor: new URL(route.request().url()).searchParams.has("after")
          ? null
          : "cursor-0",
        resetRequired: false,
      },
    }));
}

function world(overrides: Partial<World> = {}): World {
  return { models: MODELS, selectedModel: null, sent: [], ...overrides };
}

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const picker = (page: Page) =>
  page.getByRole("button", { name: /^Chat model: / });
const menu = (page: Page) => page.getByRole("menu", { name: /^Chat model: / });
const messageField = (page: Page) =>
  page.getByRole("textbox", { name: "Message this task" });
const sendButton = (page: Page) =>
  page.getByRole("button", { name: "Send", exact: true });
const modelNote = (page: Page) => page.locator('[data-slot="model-note"]');
const emptyLine = (page: Page) => conversation(page).getByText(EMPTY_LINE);
const choice = (page: Page, name: string) =>
  menu(page).getByRole("menuitemradio", { name: new RegExp(`^${name}`) });

const unavailableModels = {
  status: 503,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: "https://bakery.example/problems/test",
    title: "Unavailable",
    detail: "The models could not be read.",
    status: 503,
    code: "DEPENDENCY_UNAVAILABLE",
    retryable: false,
    requestId: "00000000-0000-4000-8000-000000000120",
    traceId: "00000000-0000-4000-8000-000000000121",
  }),
};

async function open(page: Page, state: World) {
  await mockWorld(page, state);
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  return state;
}

async function sendMessage(page: Page, text: string) {
  await messageField(page).fill(text);
  await sendButton(page).click();
  await expect(messageField(page)).toHaveValue("");
}

async function laidOut(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("The element is not laid out.");
  return box;
}

async function expectSendAtRowEnd(page: Page) {
  const send = await laidOut(sendButton(page));
  const model = await laidOut(picker(page));
  const field = await laidOut(messageField(page));
  expect(send.x).toBeGreaterThanOrEqual(model.x + model.width);
  expect(field.x + field.width - (send.x + send.width)).toBeLessThanOrEqual(16);
}

async function expectNoAxeViolations(page: Page) {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
});

test("a picked model is sent with every agent turn and kept for the task", async ({ page }) => {
  const state = await open(page, world());
  await expect(picker(page)).toHaveAccessibleName("Chat model: Agent's model");
  await expect(picker(page)).toBeEnabled();
  await expect(emptyLine(page)).toBeVisible();
  await messageField(page).fill("Shorten the welcome line.");
  await expectSendAtRowEnd(page);
  await still(page, "chat-model-picker-closed");

  await picker(page).click();
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole("group", { name: "Claude Code" }))
    .toBeVisible();
  await expect(menu(page).getByRole("group", { name: "Pi" })).toBeVisible();
  await expect(menu(page).getByRole("menuitemradio")).toHaveCount(4);
  await expect(choice(page, "Haiku 5.5")).toBeVisible();
  await expect(choice(page, "Opus 5.5")).toBeVisible();
  await expect(choice(page, "Sonnet 5.5")).toBeVisible();
  await expect(menu(page)).not.toContainText("claude-");
  await expect(
    menu(page).getByText(
      "Until you choose, chat uses the answering agent's own model.",
    ),
  ).toBeVisible();
  await expectNoAxeViolations(page);
  await still(page, "chat-model-picker-open");

  await choice(page, "Opus 5.5").click();
  await expect(menu(page)).toBeHidden();
  await expect(picker(page)).toHaveAccessibleName("Chat model: Opus 5.5");
  await expect(picker(page)).toHaveText("Opus 5.5");
  await expectSendAtRowEnd(page);

  await sendMessage(page, "Shorten the welcome line.");
  await expect(
    conversation(page).getByText("Shorten the welcome line.", { exact: true }),
  ).toBeVisible();
  await expect(emptyLine(page)).toHaveCount(0);
  await sendMessage(page, "And the footer.");
  await expect(
    conversation(page).getByText("And the footer.", { exact: true }),
  ).toBeVisible();
  await expect(emptyLine(page)).toHaveCount(0);
  expect(state.sent.map((body) => [body.intent, body.model])).toEqual([
    ["agent_request", "claude-opus-5-5"],
    ["agent_request", "claude-opus-5-5"],
  ]);
  await still(page, "chat-model-sent");

  await page.reload();
  await expect(conversation(page)).toBeVisible();
  await expect(picker(page)).toHaveAccessibleName("Chat model: Opus 5.5");
});

test("an unavailable model is shown off with the reason and cannot be picked", async ({ page }) => {
  await open(page, world());
  await picker(page).click();
  await expect(menu(page)).toBeVisible();

  const signedOut = choice(page, "Sonnet 5.5");
  await expect(signedOut).toHaveAttribute("aria-disabled", "true");
  await expect(signedOut).toContainText(SIGNED_OUT_REASON);
  const otherHarness = choice(page, "gpt-5");
  await expect(otherHarness).toHaveAttribute("aria-disabled", "true");
  await expect(otherHarness).toContainText(
    "Chat runs only on Claude Code models.",
  );
  await expect(choice(page, "Haiku 5.5")).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("a kept model that can no longer run chat is flagged in the composer", async ({ page }) => {
  await open(page, world({ selectedModel: "claude-sonnet-5-5" }));
  await expect(picker(page)).toHaveAccessibleName("Chat model: Sonnet 5.5");
  await expect(modelNote(page)).toHaveText(
    `Sonnet 5.5 can't run chat right now. ${SIGNED_OUT_REASON}`,
  );
});

test("a team note goes without a model and the picker says why", async ({ page }) => {
  const state = await open(page, world());
  await picker(page).click();
  await choice(page, "Opus 5.5").click();
  await expect(menu(page)).toBeHidden();

  await page.getByRole("radio", { name: "Team note", exact: true }).click();
  await expect(picker(page)).toBeDisabled();
  await expect(picker(page)).toHaveAccessibleName("Chat model: Opus 5.5");
  await expect(picker(page)).toHaveAccessibleDescription(
    "Team notes don't go to the agent, so they use no model.",
  );

  await sendMessage(page, "Heads up: copy review on Friday.");
  await expect(
    conversation(page).getByText("Heads up: copy review on Friday.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(emptyLine(page)).toHaveCount(0);
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0]?.intent).toBe("discussion");
  expect(state.sent[0]).not.toHaveProperty("model");
});

test("when the models cannot be read the picker offers a retry", async ({ page }) => {
  const state = world({
    modelsReply: (route) => route.fulfill(unavailableModels),
  });
  await open(page, state);
  await expect(picker(page)).toHaveAttribute("data-picker", "error");

  await picker(page).click();
  await expect(menu(page).getByText("The models could not be loaded."))
    .toBeVisible();
  state.modelsReply = undefined;
  await menu(page).getByRole("menuitem", { name: "Try again" }).click();
  await expect(picker(page)).toHaveAttribute("data-picker", "ready");
  await expect(picker(page)).toHaveAccessibleName("Chat model: Agent's model");
});

test("with no machine offering a model the picker points to Machines", async ({ page }) => {
  await open(page, world({ models: [] }));
  await expect(picker(page)).toHaveAttribute("data-picker", "empty");

  await picker(page).click();
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByText("No machine offers a model yet."))
    .toBeVisible();
  await expect(menu(page).getByRole("menuitem", { name: "Open Machines" }))
    .toHaveAttribute("href", "/machines");
  await expectNoAxeViolations(page);
  await still(page, "chat-model-picker-empty");
});
