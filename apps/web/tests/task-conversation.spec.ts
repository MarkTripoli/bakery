import { presetRead } from "./helpers/preset-read.ts";
import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
  type WebSocketRoute,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  mockAuthenticatedSession,
  mockUserPreferences,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { firstRender } from "./helpers/first-render.ts";
import { createHash } from "node:crypto";
import { shot } from "./helpers/real-api.ts";
import { fitWindow, still, wideWindow, windowStill } from "./helpers/stills.ts";
import {
  openPanelTab,
  openRunTool,
  rawOutput,
  runState,
  runTool,
  runStepsToggle,
  showRunSteps,
} from "./helpers/run-view.ts";
import { DEMO_WEBM } from "./helpers/media-fixtures.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";

const UNEXPLAINED =
  "This step failed. Bakery couldn't tell why. Open the step to see its last output.";

registerPageHealth(test);

const organizationId = "00000000-0000-4000-8000-000000000003";
const principalId = "00000000-0000-4000-8000-000000000001";
const otherPrincipalId = "00000000-0000-4000-8000-000000000002";
const applicationId = "00000000-0000-4000-8000-000000000004";
const repositoryId = "00000000-0000-4000-8000-000000000005";
const profileId = "00000000-0000-4000-8000-000000000006";
const conversationId = "00000000-0000-4000-8000-000000000008";
const taskId = "00000000-0000-4000-8000-000000000012";
const runId = "00000000-0000-4000-8000-000000000020";
const draftKey =
  `bakery.taskConversation.draft:${organizationId}:${principalId}:${taskId}`;

const baseTask = {
  id: taskId,
  applicationId,
  repositoryId,
  conversationId,
  parentTaskId: null,
  title: "Add repository onboarding",
  description: "Choose a repository and check the worker toolchain.",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: principalId,
  currentRunId: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 3,
  repositoryProfileId: profileId,
  repositoryProfileRevision: 1,
  repositoryProfileDigest: "b".repeat(64),
  observationId: null,
  observationDigest: null,
  baseSha: null,
  approvalPolicy: { plan: "human_approval" },
  planningOnly: false,
};

const stamp = (minute: number) =>
  `2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

const message = (
  sequence: number,
  messageType: "user" | "assistant" | "system",
  body: string,
  authorId: string | null = messageType === "user" ? principalId : null,
) => ({
  id: `00000000-0000-4000-8000-0000000001${String(sequence).padStart(2, "0")}`,
  conversationId,
  authorId,
  agentSessionId: null,
  messageType,
  body,
  clientMessageId: `client-${sequence}`,
  replyToId: null,
  createdAt: stamp(sequence),
  updatedAt: stamp(sequence),
  version: 1,
  sequence: String(sequence),
  intent: messageType === "assistant"
    ? "agent_output"
    : messageType === "user"
    ? "agent_request"
    : "discussion",
  commentContext: null,
  reasoning: null,
  reasoningDurationMs: null,
});

const turn = (
  status:
    | "queued"
    | "active"
    | "cancel_requested"
    | "completed"
    | "failed"
    | "canceled",
  extra: Record<string, unknown> = {},
) => ({
  id: "00000000-0000-4000-8000-000000000301",
  conversationId,
  triggerMessageId: message(1, "user", "x").id,
  agentSessionId: null,
  status,
  contextThroughSequence: null,
  finishedAt: null,
  failure: null,
  createdAt: stamp(5),
  updatedAt: stamp(5),
  version: 4,
  ...extra,
});

const steps = [
  {
    id: "s1",
    title: "Select the repository",
    detail: "Choose a repository and confirm its default branch.",
  },
  {
    id: "s2",
    title: "Verify the environment",
    detail: "Show every failed toolchain check together, with a retry action.",
  },
  {
    id: "s3",
    title: "Queue the first task",
    detail: "Wait until all required readiness checks pass.",
  },
];
const revision = (n: number, status = "proposed") => ({
  id: `00000000-0000-4000-8000-0000000004${String(n).padStart(2, "0")}`,
  taskId,
  conversationId,
  revision: n,
  body: { title: "Repository onboarding", steps, repositoryId },
  digest: String(n).repeat(64).slice(0, 64),
  status,
  proposedByTurnId: null,
  supersedesRevision: n > 1 ? n - 1 : null,
  createdAt: stamp(10 + n),
  updatedAt: stamp(10 + n),
  version: 1,
});
const approval = (
  n: number,
  extra: Record<string, unknown> = {},
) => ({
  id: `00000000-0000-4000-8000-0000000005${String(n).padStart(2, "0")}`,
  kind: "approval",
  taskId,
  conversationId,
  turnId: null,
  runId: null,
  prompt: `Approve plan revision ${n}`,
  status: "open",
  subjectType: "plan_revision",
  subjectId: revision(n).id,
  subjectDigest: revision(n).digest,
  scope: { stage: "plan" },
  policyDigest: "c".repeat(64),
  decision: null,
  decisionComment: null,
  decidedBy: null,
  decidedAt: null,
  consumedAt: null,
  consumedByRunId: null,
  revokedAt: null,
  revokedBy: null,
  expiresAt: null,
  createdAt: stamp(12),
  updatedAt: stamp(12),
  version: 7,
  mayDecide: true,
  ...extra,
});
const question = (extra: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000601",
  taskId,
  runId: null,
  conversationId,
  prompt: "Which repositories should we import?",
  responseSchema: null,
  status: "open",
  answer: null,
  answeredBy: null,
  answeredAt: null,
  createdAt: stamp(8),
  updatedAt: stamp(8),
  version: 2,
  kind: "question",
  turnId: null,
  generation: 1,
  options: [
    { id: "bakery", label: "Bakery only" },
    { id: "choose", label: "Choose repositories" },
  ],
  allowFreeText: false,
  audience: { type: "task_participants" },
  expiresAt: null,
  ...extra,
});

const problem = (
  status: number,
  code: string,
  retryable = false,
  reason?: string,
) => ({
  type: "about:blank",
  title: code,
  status,
  code,
  detail: "The server refused the request.",
  requestId: "00000000-0000-4000-8000-000000000110",
  traceId: "00000000-0000-4000-8000-000000000111",
  retryable,
  ...(reason === undefined ? {} : { reason }),
});

const teammate = {
  principalId: otherPrincipalId,
  principalType: "human",
  displayName: "Dana Teammate",
};
const me = {
  principalId,
  principalType: "human",
  displayName: "Alex Builder",
};

const proposalId = "00000000-0000-4000-8000-000000000031";
const proposedSteps = [
  { id: "brief", uses: "agent.work", name: "Write the brief" },
  { id: "build", uses: "agent.work", name: "Build the change" },
  { id: "review", uses: "review.independent", name: "Review it" },
];

const proposal = (extra: Record<string, unknown> = {}) => ({
  id: proposalId,
  conversationId,
  turnId: "00000000-0000-4000-8000-000000000032",
  messageId: message(2, "assistant", "").id,
  workflowId: null,
  baseDraftVersion: null,
  stepChanges: null as unknown[] | null,
  targetManaged: false,
  targetCopyWorkflowId: null as string | null,
  name: "Release checklist",
  definition: { steps: proposedSteps },
  digest: "sha256:0001",
  state: "waiting",
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  supersededByVersionId: null,
  createdAt: stamp(5),
  updatedAt: stamp(5),
  version: 1,
  ...extra,
});

type World = {
  outputless?: boolean;
  spendLimits?: boolean;
  participants: Record<string, unknown>[];
  plans: Record<string, unknown>[];
  task: Record<string, unknown>;
  messages: ReturnType<typeof message>[];
  turns: ReturnType<typeof turn>[];
  revisions: ReturnType<typeof revision>[];
  approvals: ReturnType<typeof approval>[];
  questions: ReturnType<typeof question>[];
  messagesStatus: number;
  /** Status of the plan, approval and question list reads. */
  sectionsStatus: number;
  sent: { key: string | undefined; body: Record<string, unknown> }[];
  decisions: {
    id: string;
    key: string | undefined;
    body: Record<string, unknown>;
  }[];
  answers: {
    id: string;
    key: string | undefined;
    body: Record<string, unknown>;
  }[];
  cancels: { id: string; ifMatch: string | undefined }[];
  patches: { ifMatch: string | undefined; body: Record<string, unknown> }[];
  references: Record<string, unknown>[];
  referencesStatus: number;
  decideReply?: (route: Route) => Promise<void> | void;
  answerReply?: (route: Route) => Promise<void> | void;
  sendReply?: (route: Route, attempt: number) => Promise<void> | void;
  capabilities: { action: string; canRequest: boolean; reason: string }[];
  /** The people the mention picker offers, as the server reads them. */
  candidates: {
    principalId: string;
    displayName: string;
    hasAccess: boolean;
    gainsAccessOnSend: boolean;
  }[];
  /** Reading the candidates answers this status. */
  candidatesStatus: number;
  /** The reader may share the conversation (the People added link). */
  canShare: boolean;
  canWrite: boolean;
  taskPatchStatus: number;
  /** People a mention opened the conversation to. */
  grants: Record<string, unknown>[];
  /** Taking a grant back answers this status (412 is the version conflict). */
  revokeStatus: number;
  revokes: { principalId: string; ifMatch: string | undefined }[];
  /** Who can give access to the conversation, for a writer who may not (up to three). */
  sharers: { principalId: string; displayName: string }[];
  /** Reading the sharers answers this status. */
  sharersStatus: number;
  /** The search texts the picker asked for. */
  searches: string[];
  proposals: ReturnType<typeof proposal>[];
  proposalsStatus: number;
  canManageWorkflows: boolean;
  role: string;
  proposalChecks: { path: string; code: string; message: string }[];
  proposalDecisions: {
    id: string;
    key: string | undefined;
    ifMatch: string | undefined;
    body: Record<string, unknown>;
  }[];
  proposalReply?: (route: Route, attempt: number) => Promise<void> | void;
};

function world(overrides: Partial<World> = {}): World {
  return {
    participants: [],
    plans: [],
    task: { ...baseTask },
    messages: [
      message(1, "user", "Let's make onboarding feel straightforward."),
      message(
        2,
        "assistant",
        "I reviewed the repository profile. The plan adds a readiness check.",
      ),
      message(
        3,
        "user",
        "Please show missing checks together.",
        otherPrincipalId,
      ),
    ],
    turns: [],
    revisions: [revision(3)],
    approvals: [approval(3)],
    questions: [question()],
    messagesStatus: 200,
    sectionsStatus: 200,
    sent: [],
    decisions: [],
    answers: [],
    cancels: [],
    patches: [],
    references: [],
    referencesStatus: 200,
    capabilities: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
      action,
      canRequest: action === "cancel",
      reason: action === "cancel" ? "allowed" : "unsupported",
    })),
    candidates: [
      {
        principalId: "00000000-0000-4000-8000-0000000000a1",
        displayName: "Ana Ruiz",
        hasAccess: true,
        gainsAccessOnSend: false,
      },
      {
        principalId: "00000000-0000-4000-8000-0000000000a2",
        displayName: "Sam Patel",
        hasAccess: false,
        gainsAccessOnSend: true,
      },
      {
        principalId: "00000000-0000-4000-8000-0000000000a3",
        displayName: "Samir Okafor",
        hasAccess: false,
        gainsAccessOnSend: false,
      },
    ],
    candidatesStatus: 200,
    canShare: false,
    canWrite: false,
    taskPatchStatus: 200,
    grants: [],
    revokeStatus: 200,
    revokes: [],
    sharers: [
      {
        principalId: "00000000-0000-4000-8000-0000000000e1",
        displayName: "Dana Lee",
      },
      {
        principalId: "00000000-0000-4000-8000-0000000000e2",
        displayName: "Omar Haddad",
      },
    ],
    sharersStatus: 200,
    searches: [],
    proposals: [],
    proposalsStatus: 200,
    canManageWorkflows: true,
    role: "developer",
    proposalChecks: [],
    proposalDecisions: [],
    ...overrides,
  };
}

const page_ = <T>(items: T[]) => ({ items, nextCursor: null });

async function mockWorld(page: Page, state: World) {
  await page.route(
    "**/v1/spend-settings",
    (route) =>
      route.fulfill({
        json: { enforceLimits: state.spendLimits ?? true, version: 1 },
      }),
  );
  await page.route(
    `**/v1/organizations/${organizationId}/effective-access`,
    (route) =>
      route.fulfill({
        json: {
          organizationId,
          role: state.role,
          capabilities: [
            ...state.canShare ? ["conversation:share"] : [],
            ...state.canWrite ? ["task:write", "run:write"] : [],
            ...state.canManageWorkflows ? ["workflow:manage"] : [],
          ],
        },
      }),
  );
  await page.route(
    (url) =>
      url.pathname === `/v1/conversations/${conversationId}/mention-candidates`,
    (route) => {
      const url = new URL(route.request().url());
      const text = (url.searchParams.get("query") ?? "").toLowerCase();
      state.searches.push(text);
      if (state.candidatesStatus !== 200) {
        return route.fulfill({
          status: state.candidatesStatus,
          contentType: "application/problem+json",
          json: problem(state.candidatesStatus, "UNAVAILABLE", true),
        });
      }
      const found = state.candidates.filter((entry) =>
        entry.displayName.toLowerCase().includes(text)
      );
      const limit = Number(url.searchParams.get("limit") ?? 10);
      const from = Number(url.searchParams.get("cursor") ?? 0);
      const next = from + limit;
      return route.fulfill({
        json: {
          items: found.slice(from, next),
          nextCursor: next < found.length ? String(next) : null,
        },
      });
    },
  );
  await page.route(
    (url) =>
      url.pathname === `/v1/conversations/${conversationId}/access/sharers`,
    (route) =>
      state.sharersStatus === 200
        ? route.fulfill({ json: { items: state.sharers } })
        : route.fulfill({
          status: state.sharersStatus,
          contentType: "application/problem+json",
          json: problem(state.sharersStatus, "UNAVAILABLE", false),
        }),
  );
  await page.route(
    (url) => url.pathname === `/v1/conversations/${conversationId}/access`,
    (route) => route.fulfill({ json: page_(state.grants) }),
  );
  await page.route(
    (url) =>
      /^\/v1\/conversations\/[^/]+\/access\/[^/]+\/revoke$/.test(url.pathname),
    (route) => {
      const request = route.request();
      const principal = new URL(request.url()).pathname.split("/")[5];
      state.revokes.push({
        principalId: principal,
        ifMatch: request.headers()["if-match"],
      });
      if (state.revokeStatus !== 200) {
        return route.fulfill({
          status: state.revokeStatus,
          contentType: "application/problem+json",
          json: problem(
            state.revokeStatus,
            state.revokeStatus === 412 ? "PRECONDITION_FAILED" : "UNAVAILABLE",
            false,
          ),
        });
      }
      const grant = state.grants.find((entry) =>
        entry.principalId === principal
      );
      state.grants = state.grants.filter((entry) =>
        entry.principalId !== principal
      );
      return route.fulfill({ json: { ...grant, revokedAt: stamp(59) } });
    },
  );
  await page.route(
    `**/v1/tasks/${taskId}/references`,
    (route) =>
      state.referencesStatus === 200
        ? route.fulfill({ json: { items: state.references } })
        : route.fulfill({
          status: state.referencesStatus,
          json: { title: "Unavailable", status: state.referencesStatus },
        }),
  );
  await page.route(`**/v1/tasks/${taskId}`, (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      state.patches.push({
        ifMatch: request.headers()["if-match"],
        body: request.postDataJSON(),
      });
      if (state.taskPatchStatus !== 200) {
        return route.fulfill({
          status: state.taskPatchStatus,
          contentType: "application/problem+json",
          json: problem(
            state.taskPatchStatus,
            state.taskPatchStatus === 412 ? "PRECONDITION_FAILED" : "INTERNAL",
          ),
        });
      }
      state.task = {
        ...state.task,
        ...request.postDataJSON(),
        version: Number(state.task.version) + 1,
      };
    }
    return route.fulfill({ json: state.task });
  });
  await page.route(
    `**/v1/conversations/${conversationId}/messages*`,
    (route) => {
      const request = route.request();
      if (request.method() === "POST") {
        state.sent.push({
          key: request.headers()["idempotency-key"],
          body: request.postDataJSON(),
        });
        if (state.sendReply) {
          return state.sendReply(route, state.sent.length);
        }
        const body = request.postDataJSON() as { body: string; intent: string };
        const created = message(10 + state.sent.length, "user", body.body);
        state.messages.push(created);
        return route.fulfill({ status: 201, json: created });
      }
      if (state.messagesStatus !== 200) {
        return route.fulfill({
          status: state.messagesStatus,
          contentType: "application/problem+json",
          json: problem(
            state.messagesStatus,
            state.messagesStatus === 403 ? "AUTH_FORBIDDEN" : "INTERNAL",
          ),
        });
      }
      // Newest first, as the server pages them.
      return route.fulfill({
        json: page_(
          [...state.messages].sort((a, b) =>
            Number(b.sequence) - Number(a.sequence)
          ),
        ),
      });
    },
  );
  await page.route(
    `**/v1/conversations/${conversationId}/participants*`,
    (route) => route.fulfill({ json: page_(state.participants) }),
  );
  await page.route(
    "**/v1/coordination-plans*",
    (route) => route.fulfill({ json: page_(state.plans) }),
  );
  await page.route(
    `**/v1/conversations/${conversationId}/turns*`,
    (route) => route.fulfill({ json: page_(state.turns) }),
  );
  await page.route(`**/v1/conversation-turns/*/cancel`, (route) => {
    const request = route.request();
    const id = request.url().split("/conversation-turns/")[1].split("/")[0];
    state.cancels.push({ id, ifMatch: request.headers()["if-match"] });
    state.turns = [turn("cancel_requested", { version: 5 })];
    return route.fulfill({ json: state.turns[0] });
  });
  await page.route(
    "**/v1/plan-revisions*",
    (route) =>
      state.sectionsStatus === 200
        ? route.fulfill({ json: page_([...state.revisions].reverse()) })
        : route.fulfill({
          status: state.sectionsStatus,
          contentType: "application/problem+json",
          json: problem(
            state.sectionsStatus,
            state.sectionsStatus === 403 ? "AUTH_FORBIDDEN" : "INTERNAL",
          ),
        }),
  );
  await page.route(
    "**/v1/approvals*",
    (route) =>
      state.sectionsStatus === 200
        ? route.fulfill({ json: page_(state.approvals) })
        : route.fulfill({
          status: state.sectionsStatus,
          contentType: "application/problem+json",
          json: problem(
            state.sectionsStatus,
            state.sectionsStatus === 403 ? "AUTH_FORBIDDEN" : "INTERNAL",
          ),
        }),
  );
  await page.route("**/v1/approvals/*/decision", (route) => {
    const request = route.request();
    const id = request.url().split("/approvals/")[1].split("/")[0];
    state.decisions.push({
      id,
      key: request.headers()["idempotency-key"],
      body: request.postDataJSON(),
    });
    if (state.decideReply) return state.decideReply(route);
    const found = state.approvals.find((item) => item.id === id)!;
    const body = request.postDataJSON() as { decision: string };
    const decided = {
      ...found,
      status: "answered",
      decision: body.decision,
      version: found.version + 1,
    };
    state.approvals = state.approvals.map((item) =>
      item.id === id ? decided : item
    );
    if (body.decision === "approve") {
      state.revisions = state.revisions.map((item) =>
        item.id === found.subjectId ? { ...item, status: "approved" } : item
      );
    }
    return route.fulfill({ json: decided });
  });
  await page.route(
    "**/v1/questions*",
    (route) =>
      state.sectionsStatus === 200
        ? route.fulfill({ json: page_(state.questions) })
        : route.fulfill({
          status: state.sectionsStatus,
          contentType: "application/problem+json",
          json: problem(
            state.sectionsStatus,
            state.sectionsStatus === 403 ? "AUTH_FORBIDDEN" : "INTERNAL",
          ),
        }),
  );
  await page.route("**/v1/questions/*/answer", (route) => {
    const request = route.request();
    const id = request.url().split("/questions/")[1].split("/")[0];
    state.answers.push({
      id,
      key: request.headers()["idempotency-key"],
      body: request.postDataJSON(),
    });
    if (state.answerReply) return state.answerReply(route);
    const answered = question({
      status: "answered",
      answer: (request.postDataJSON() as { answer: unknown }).answer,
      version: 3,
    });
    state.questions = [answered];
    return route.fulfill({ json: answered });
  });
  await page.route(
    `**/v1/runs/${runId}/controls`,
    (route) => route.fulfill({ json: { runId, actions: state.capabilities } }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route(
    "**/v1/workflow-presets*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route(
    `**/v1/conversations/${conversationId}/workflow-definition-proposals*`,
    (route) =>
      state.proposalsStatus === 200
        ? route.fulfill({ json: page_(state.proposals) })
        : route.fulfill({
          status: state.proposalsStatus,
          contentType: "application/problem+json",
          json: problem(state.proposalsStatus, "INTERNAL"),
        }),
  );
  await page.route("**/v1/workflow-validations", (route) =>
    route.fulfill({
      json: {
        valid: state.proposalChecks.length === 0,
        errors: state.proposalChecks,
        warnings: [],
        normalizedDigest: null,
      },
    }));
  await page.route(
    "**/v1/workflow-definition-proposals/*/decisions",
    (route) => {
      const request = route.request();
      const id = request.url().split("/workflow-definition-proposals/")[1]
        .split("/")[0];
      const body = request.postDataJSON() as { decision: string };
      state.proposalDecisions.push({
        id,
        key: request.headers()["idempotency-key"],
        ifMatch: request.headers()["if-match"],
        body,
      });
      if (state.proposalReply) {
        return state.proposalReply(route, state.proposalDecisions.length);
      }
      const accepted = body.decision === "accept";
      const decided = proposal({
        state: accepted ? "accepted" : "rejected",
        decidedBy: otherPrincipalId,
        decidedByName: "Alex Builder",
        decidedAt: stamp(9),
        workflowId: accepted ? "00000000-0000-4000-8000-000000000040" : null,
        version: 2,
      });
      state.proposals = [decided];
      return route.fulfill({ json: decided });
    },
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

const conversation = (page: Page) =>
  page.getByRole("region", { name: "Conversation", exact: true });
const plan = (page: Page) => page.locator('[data-ui-region="plan-revision"]');
const approve = (page: Page, n: number) =>
  page.getByRole("button", { name: `Approve plan, version ${n}`, exact: true });

const planCard = (page: Page) =>
  page.locator('details[data-ui-region="plan-card"]');

async function showPlan(page: Page) {
  const card = planCard(page);
  await expect(card).toBeAttached();
  if (await card.evaluate((node) => (node as HTMLDetailsElement).open)) return;
  await card.locator("summary").click();
  await expect(card).toHaveJSProperty("open", true);
}

async function planningSwitch(page: Page) {
  const toggle = page.getByRole("menuitemcheckbox", { name: "Planning only" });
  if (!(await toggle.isVisible())) {
    await page.getByRole("button", { name: "More task actions" }).click();
  }
  await expect(toggle).toBeVisible();
  return toggle;
}

async function hidePlan(page: Page) {
  const card = planCard(page);
  if (await card.evaluate((node) => (node as HTMLDetailsElement).open)) {
    await card.locator("summary").click();
    await expect(card).toHaveJSProperty("open", false);
  }
}

async function open(page: Page, state: World = world()) {
  await mockWorld(page, state);
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  return state;
}

test.beforeEach(async ({ page }) => {
  await mockAuthenticatedSession(page);
});

for (const width of [1024, 1280]) {
  test(`the header keeps the title, status and actions inside the page at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const header = page.locator('[data-ui-region="task-conversation"] header')
      .first();
    const status = page.locator('[data-ui-region="task-status"]');
    await expect(status).toBeVisible();
    const headerBox = (await header.boundingBox())!;
    for (
      const part of [
        page.getByRole("heading", { level: 1 }),
        status,
        page.getByRole("button", { name: "More task actions" }),
      ]
    ) {
      const box = (await part.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(headerBox.x - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(
        headerBox.x + headerBox.width + 1,
      );
      expect(box.y + box.height).toBeLessThanOrEqual(
        headerBox.y + headerBox.height + 1,
      );
    }
    await expect(page.locator('[data-ui-region="stage-strip"]')).toHaveCount(0);
  });
}

test("renders the transcript with attribution, plan, question and status", async ({ page }) => {
  await open(page);
  await showPlan(page);
  const transcript = page.getByRole("log", { name: "Conversation transcript" });
  await expect(transcript.getByText("Let's make onboarding")).toBeVisible();
  await expect(transcript.locator('[data-variant="person"]').first())
    .toContainText("You");
  await expect(transcript.locator('[data-variant="agent"]')).toContainText(
    "Agent",
  );
  await expect(transcript.getByText("A teammate")).toBeVisible();
  // Oldest first.
  const bodies = await transcript.locator("article").allTextContents();
  expect(bodies[0]).toContain("Let's make onboarding");
  expect(bodies.at(-1)).toContain("show missing checks");
  await expect(plan(page)).toContainText("Plan, version 3");
  await expect(plan(page).getByRole("listitem")).toHaveCount(3);
  await expect(plan(page)).toContainText("1. Select the repository");
  await expect(approve(page, 3)).toBeEnabled();
  await still(page, "plan-conversation");
  await expect(
    page.getByRole("button", { name: "Request changes", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Reject", exact: true }))
    .toBeVisible();
  await expect(page.getByText("Which repositories should we import?"))
    .toBeVisible();
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "Plan · Waiting for an answer",
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("the task menu shows the short task id and copies the whole one", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await page.getByRole("button", { name: "More task actions" }).click();
  const copy = page.getByText(/^Copy task ID/);
  await expect(copy).toContainText(taskId.slice(0, 8));
  await expect(copy).not.toContainText(taskId.slice(0, 9));
  await copy.click();
  await expect(page.getByText("Task ID copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    taskId,
  );
});

test("the brief is not a synthetic transcript message", async ({ page }) => {
  await open(page);
  await expect(page.locator('[data-ui-region="task-brief"]')).toContainText(
    "Choose a repository and check the worker toolchain.",
  );
  await expect(
    page.getByRole("log").locator("article", { hasText: "Task brief" }),
  ).toHaveCount(0);
});

const brief = (page: Page) => page.locator('[data-ui-region="task-brief"]');
const editBrief = (page: Page) =>
  page.getByRole("button", { name: "Edit title and brief" });
const saveBrief = (page: Page) =>
  brief(page).getByRole("button", { name: "Save", exact: true });

test("a writer renames a draft task and rewrites its brief", async ({ page }) => {
  const state = await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  const title = brief(page).getByLabel("Title");
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Add repository onboarding");
  await expect(brief(page)).toContainText(
    "What you want done. The agent reads this when a run starts.",
  );
  await expect(brief(page).getByText("Task brief")).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await still(page, "task-brief-editing");
  await title.fill("  Repository onboarding  ");
  await brief(page).getByLabel("Brief").fill("Show every missing check.");
  await saveBrief(page).click();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(brief(page)).toContainText("Show every missing check.");
  await expect(
    conversation(page).getByRole("heading", { level: 1 }),
  ).toHaveText("Repository onboarding");
  expect(state.patches).toEqual([{
    ifMatch: '"v3"',
    body: {
      title: "Repository onboarding",
      description: "Show every missing check.",
    },
  }]);
});

test("a save after the session ended says so, offers Sign in and keeps the brief", async ({ page }) => {
  test.setTimeout(laneBudgetMs(60_000));
  const state = await open(
    page,
    world({ canWrite: true, taskPatchStatus: 401 }),
  );
  let ended = true;
  await page.route("**/v1/me", (route) =>
    ended
      ? route.fulfill({
        status: 401,
        contentType: "application/problem+json",
        json: problem(401, "AUTH_EXPIRED"),
      })
      : route.fallback());
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("Keep this unsaved brief.");
  await saveBrief(page).click();
  await expect(brief(page).getByRole("alert")).toHaveText(
    /Your session ended\. Sign in again\./,
  );
  await expect(brief(page)).not.toContainText("Try again");
  if (test.info().project.name === "desktop") await wideWindow(page);
  await still(page, "task-brief-signed-out");
  await brief(page).getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in\?reason=expired$/);
  state.taskPatchStatus = 200;
  ended = false;
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await expect(brief(page).getByLabel("Brief")).toHaveValue(
    "Keep this unsaved brief.",
  );
  await expect.poll(() =>
    page.evaluate(() =>
      Object.keys(sessionStorage).filter((key) =>
        key.startsWith("bakery.task.briefDraft")
      )
    )
  ).toEqual([]);
  await saveBrief(page).click();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(brief(page)).toContainText("Keep this unsaved brief.");
  await page.reload();
  await expect(editBrief(page)).toBeVisible();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
});

test("a brief draft another person left in this tab is not opened", async ({ page }) => {
  await page.addInitScript((id) => {
    sessionStorage.setItem(
      `bakery.task.briefDraft.v2:00000000-0000-4000-8000-0000000000ff:${id}`,
      JSON.stringify({ title: "Not mine", description: "Someone else" }),
    );
  }, taskId);
  await open(page, world({ canWrite: true }));
  await expect(editBrief(page)).toBeVisible();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(brief(page)).not.toContainText("Someone else");
});

for (const width of [1440, 390]) {
  test(
    `a long unbroken word wraps inside the brief bubble at ${width}`,
    async ({ page }, testInfo) => {
      test.skip(
        testInfo.project.name !== "desktop",
        "the window width is set by the test",
      );
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const token = `https://example.test/${"a1b2c3d4".repeat(35)}`;
      await open(
        page,
        world({ task: { ...baseTask, description: `See ${token} first.` } }),
      );
      await expect(brief(page)).toContainText(token);
      const overflowing = await brief(page).evaluate((root) =>
        [root, ...root.querySelectorAll("*")].filter((element) =>
          !element.classList.contains("sr-only") &&
          element.scrollWidth > element.clientWidth + 1
        ).map((element) => element.outerHTML.slice(0, 120))
      );
      expect(overflowing).toEqual([]);
      const pageOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
      );
      expect(pageOverflow).toBeLessThanOrEqual(0);
      await still(page, `task-brief-long-word-${width}`);
    },
  );
}

const readNineMinutesAgo = () =>
  new Date(Date.now() - 9 * 60_000).toISOString();

const sentReference = (
  position: number,
  extra: Record<string, unknown>,
) => ({
  position,
  href: null,
  status: "read",
  title: null,
  state: null,
  fetchedAt: readNineMinutesAgo(),
  artifactId: null,
  versionId: null,
  ...extra,
});

const everyKindBrief = () =>
  world({
    canWrite: true,
    task: {
      ...baseTask,
      description:
        "Check [ref:1], [ref:2], [ref:3], [ref:4], [ref:5], [ref:6] and [ref:7].",
    },
    references: [
      sentReference(1, {
        type: "github.pull_request",
        key: "acme/storefront!219",
        label: "Pull request #219",
        href: "https://github.com/acme/storefront/pull/219",
        title: "Add the basket total",
        state: "merged",
      }),
      sentReference(2, {
        type: "github.repository",
        key: "acme/storefront",
        label: "acme/storefront",
        href: "https://github.com/acme/storefront",
        title: "storefront",
      }),
      sentReference(3, {
        type: "linear.issue",
        key: "NW-163",
        label: "Issue NW-163",
        href: "https://linear.app/acme/issue/NW-163",
        title: "Basket total rounds the wrong way",
        state: "In progress",
      }),
      sentReference(4, {
        type: "jira.issue",
        key: "SHOP-381",
        label: "Issue SHOP-381",
        href: "https://acme.atlassian.net/browse/SHOP-381",
        title: "Checkout fails on Safari",
        state: "To do",
      }),
      sentReference(5, {
        type: "github.issue",
        key: "acme/private#90",
        label: "Issue #90",
        href: "https://github.com/acme/private/issues/90",
        status: "no_access",
      }),
      sentReference(6, {
        type: "github.issue",
        key: "acme/storefront#91",
        label: "Issue #91",
        href: "https://github.com/acme/storefront/issues/91",
        status: "not_found",
      }),
      sentReference(7, {
        type: "github.pull_request",
        key: "acme/storefront!220",
        label: "Pull request #220",
        href: "https://github.com/acme/storefront/pull/220",
        status: "unavailable",
      }),
    ],
  });

const taggedBrief = () =>
  world({
    canWrite: true,
    task: {
      ...baseTask,
      description:
        "Fix [ref:1] first, then [ref:2] and [ref:3]. Use [ref:4] and [ref:5].",
    },
    references: [
      sentReference(1, {
        type: "github.issue",
        key: "acme/storefront#88",
        label: "Issue #88",
        href: "https://github.com/acme/storefront/issues/88",
        title: "Checkout fails on Safari",
        state: "open",
      }),
      sentReference(2, {
        type: "jira.issue",
        key: "SHOP-381",
        label: "Issue SHOP-381",
        status: "no_access",
      }),
      sentReference(3, {
        type: "linear.issue",
        key: "NW-163",
        label: "Issue NW-163",
        status: "unavailable",
        href: null,
      }),
      sentReference(4, {
        type: "skill",
        key:
          "11111111-1111-4111-8111-111111111111@22222222-2222-4222-8222-222222222222",
        label: "review-checklist",
        title: "review-checklist",
        state: "v3",
      }),
      sentReference(5, {
        type: "mcp.connection",
        key: "33333333-3333-4333-8333-333333333333",
        label: "Docs search",
        title: "Docs search",
      }),
    ],
  });

test("the brief shows what was tagged as chips, never as markers", async ({ page }) => {
  await wideWindow(page);
  await open(page, taggedBrief());
  await expect(brief(page).getByRole("button")).toHaveCount(6);
  await expect(page.getByText("[ref:")).toHaveCount(0);
  await expect(
    brief(page).getByRole("button", {
      name: "GitHub issue #88, Checkout fails on Safari",
    }),
  ).toContainText("Issue #88 · Checkout fails on Safari");
  await expect(
    brief(page).getByRole("button", { name: "Jira issue SHOP-381, no access" }),
  ).toContainText("Issue SHOP-381 · No access");
  await expect(
    brief(page).getByRole("button", {
      name: "Linear issue NW-163, unavailable",
    }),
  ).toContainText("Issue NW-163 · Unavailable");
  await still(page, "task-brief-chips");
});

test(
  "a reference the brief does not mark is still listed as a chip (#2303)",
  async ({ page }, testInfo) => {
    const phone = testInfo.project.name === "mobile";
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    else await wideWindow(page);
    await open(
      page,
      world({
        task: { ...baseTask, description: "Review the attached pull request." },
        references: [
          sentReference(1, {
            type: "github.pull_request",
            key: "acme/storefront!219",
            label: "Pull request #219",
            href: "https://github.com/acme/storefront/pull/219",
            title: "Add the basket total",
            state: "open",
          }),
        ],
      }),
    );
    await expect(brief(page).getByText("Review the attached pull request."))
      .toBeVisible();
    await expect(brief(page).getByText("Sent with this task")).toBeVisible();
    const chip = brief(page).getByRole("button", {
      name: "GitHub pull request #219, Add the basket total",
    });
    await chip.scrollIntoViewIfNeeded();
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(
      "Pull request #219 · Add the basket total",
    );
    await expect(page.getByText("[ref:")).toHaveCount(0);
    const frame = (await brief(page).boundingBox())!;
    const box = (await chip.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(frame.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
    await still(page, phone ? "task-brief-sent-phone" : "task-brief-sent");
  },
);

test("when the tags did not load, Edit says why and Try again brings the chips back", async ({ page }) => {
  const state = await open(page, { ...taggedBrief(), referencesStatus: 503 });
  await expect(editBrief(page)).toBeDisabled();
  await expect(
    page.getByText(
      "The links and tags in this brief did not load, so it cannot be edited yet.",
    ),
  ).toBeVisible();
  state.referencesStatus = 200;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(brief(page).getByRole("button")).toHaveCount(6);
  await expect(editBrief(page)).toBeEnabled();
  await expect(page.getByText("did not load, so it cannot")).toHaveCount(0);
  await editBrief(page).click();
  await expect(brief(page).getByRole("textbox", { name: "Brief" }))
    .toContainText("Checkout fails on Safari");
});

test("a chip opens a card with what the agent got, and Escape closes it", async ({ page }) => {
  await wideWindow(page);
  await open(page, taggedBrief());
  await fitWindow(page);
  await brief(page).getByRole("button", { name: /GitHub issue #88/ }).click();
  const card = page.getByRole("dialog");
  await expect(card).toContainText("What the agent got");
  await expect(card).toContainText("Checkout fails on Safari");
  await expect(card).toContainText("Open · acme/storefront");
  await expect(card).toContainText(
    "Read when you sent the message, 9 minutes ago",
  );
  await expect(card.getByRole("link", { name: "Open in GitHub" }))
    .toHaveAttribute(
      "href",
      "https://github.com/acme/storefront/issues/88",
    );
  await expect(card.getByRole("button")).toHaveCount(0);
  await still(page, "task-brief-chip-card");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a reference Bakery could not read says why, and the card says the agent got only the link", async ({ page }) => {
  await wideWindow(page);
  await open(page, taggedBrief());
  await fitWindow(page);
  await brief(page).getByRole("button", { name: /Jira issue SHOP-381/ })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Bakery couldn't read this: no connected Jira account can see it.",
  );
  await expect(page.getByRole("dialog")).toContainText("Only the link.");
  await expect(page.getByRole("dialog")).toContainText(
    "Checked when you sent the message, 9 minutes ago",
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    "The agent got only the link",
  );
  await still(page, "task-brief-chip-no-access");
  await page.keyboard.press("Escape");
  await brief(page).getByRole("button", { name: /Linear issue NW-163/ })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Linear didn't answer when you sent the message.",
  );
});

test("every kind of reference, readable or not, opens a card that says what the agent got", async ({ page }) => {
  await wideWindow(page);
  await open(page, everyKindBrief());
  await fitWindow(page);
  await expect(brief(page).getByRole("button")).toHaveCount(8);
  await expect(page.getByText("[ref:")).toHaveCount(0);
  await still(page, "task-brief-kinds");
  const cards = [
    [
      "github-pull-request",
      "GitHub pull request",
      "Open in GitHub",
      "https://github.com/acme/storefront/pull/219",
      "Add the basket total",
    ],
    [
      "github-repository",
      "GitHub repository",
      "Open in GitHub",
      "https://github.com/acme/storefront",
      "storefront",
    ],
    [
      "linear-issue",
      "Linear issue",
      "Open in Linear",
      "https://linear.app/acme/issue/NW-163",
      "Basket total rounds the wrong way",
    ],
    [
      "jira-issue",
      "Jira issue",
      "Open in Jira",
      "https://acme.atlassian.net/browse/SHOP-381",
      "Checkout fails on Safari",
    ],
    [
      "github-no-access",
      "GitHub issue",
      "Open in GitHub",
      "https://github.com/acme/private/issues/90",
      "no connected GitHub account can see it.",
    ],
    [
      "github-not-found",
      "GitHub issue",
      "Open in GitHub",
      "https://github.com/acme/storefront/issues/91",
      "GitHub says this doesn't exist.",
    ],
    [
      "github-unavailable",
      "GitHub pull request",
      "Open in GitHub",
      "https://github.com/acme/storefront/pull/220",
      "GitHub didn't answer when you sent the message.",
    ],
  ] as const;
  for (const [index, card] of cards.entries()) {
    const [kind, noun, action, href, text] = card;
    await brief(page).getByRole("button").nth(index + 1).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(noun);
    await expect(dialog).toContainText(text);
    await expect(dialog).toContainText(
      index < 4
        ? "Read when you sent the message, 9 minutes ago"
        : "Checked when you sent the message, 9 minutes ago",
    );
    await expect(dialog.getByRole("link", { name: action })).toHaveAttribute(
      "href",
      href,
    );
    await still(page, `task-brief-kind-${kind}`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await expect(brief(page).getByRole("button").nth(5)).toContainText(
    "No access",
  );
  await expect(brief(page).getByRole("button").nth(6)).toContainText(
    "Not found",
  );
  await expect(brief(page).getByRole("button").nth(7)).toContainText(
    "Unavailable",
  );
});

test("moving a locked tagged brief to the message box carries each reference as its link, skill or name", async ({ page }) => {
  await wideWindow(page);
  const state = await open(page, taggedBrief());
  const message = page.getByRole("textbox", { name: "Message this task" });
  await editBrief(page).click();
  await brief(page).getByRole("textbox", { name: "Brief" }).focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Then check it twice.");
  await startRunElsewhere(page, state);
  await brief(page).getByRole("button", { name: "Move to message box" })
    .click();
  await expect(message).toHaveValue(
    "Fix https://github.com/acme/storefront/issues/88 first, then Issue SHOP-381 and Issue NW-163. Use /review-checklist and @Docs search. Then check it twice.",
  );
  await still(page, "task-brief-moved-to-message");
  expect(state.sent).toHaveLength(0);
});

test("a skill or a connected server opens a card with no action", async ({ page }) => {
  await open(page, taggedBrief());
  await brief(page).getByRole("button", { name: /Skill review-checklist/ })
    .click();
  const card = page.getByRole("dialog");
  await expect(card).toContainText("Skill · v3");
  await expect(card).toContainText(
    "This skill at version 3, loaded for this task.",
  );
  await expect(card.getByRole("link")).toHaveCount(0);
  await expect(card.getByRole("button")).toHaveCount(0);
});

test("editing a tagged brief keeps its chips and the text around them", async ({ page }) => {
  await wideWindow(page);
  const state = await open(page, taggedBrief());
  await editBrief(page).click();
  const editor = brief(page).getByRole("textbox", { name: "Brief" });
  await expect(editor.getByRole("button")).toHaveCount(5);
  await expect(page.getByText("[ref:")).toHaveCount(0);
  await expect(brief(page)).toContainText(
    "Links and tags stay as they were sent. To add one, send it in a message.",
  );
  await expect(brief(page)).not.toContainText(
    "What you want done. The agent reads this when a run starts.",
  );
  await still(page, "task-brief-chips-editing");
  await editor.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await expect(editor.getByRole("button")).toHaveCount(5);
  await page.keyboard.type("Look at ");
  await page.keyboard.press("Backspace");
  await expect(editor.getByRole("button")).toHaveCount(5);
  await saveBrief(page).click();
  await expect(brief(page).getByRole("textbox", { name: "Task brief" }))
    .toBeVisible();
  expect(state.patches).toHaveLength(1);
  const sent = String(state.patches[0].body.description);
  expect(sent).toContain("Look at");
  expect(sent).not.toContain("Fix");
  expect(sent).not.toContain("first");
  expect(sent.match(/\[ref:\d\]/g)).toEqual([
    "[ref:1]",
    "[ref:2]",
    "[ref:3]",
    "[ref:4]",
    "[ref:5]",
  ]);
});

test("a chip card in the brief editor has no Remove", async ({ page }) => {
  await open(page, taggedBrief());
  await editBrief(page).click();
  await brief(page).getByRole("button", { name: /GitHub issue #88/ }).click();
  const card = page.getByRole("dialog");
  await expect(card.getByRole("link", { name: "Open in GitHub" }))
    .toBeVisible();
  await expect(card.getByRole("button")).toHaveCount(0);
});

const tenReferences = () =>
  world({
    canWrite: true,
    task: {
      ...baseTask,
      description: Array.from({ length: 10 }, (_, n) => `Check [ref:${n + 1}]`)
        .join(", ") + ".",
    },
    references: Array.from({ length: 10 }, (_, n) =>
      sentReference(n + 1, {
        type: "github.issue",
        key: `acme/storefront#${100 + n}`,
        label: `Issue #${100 + n}`,
        href: `https://github.com/acme/storefront/issues/${100 + n}`,
        title: n === 4
          ? "Checkout fails on Safari when the basket holds a discounted gift card and a saved address"
          : `Fix the sixth step of flow ${n + 1}`,
        state: "open",
      })),
  });

test("ten references wrap as whole chips and the long title is cut, not the number", async ({ page }) => {
  await wideWindow(page);
  await open(page, tenReferences());
  const chips = brief(page).getByRole("button").filter({
    hasNotText: "Edit title and brief",
  });
  await expect(chips).toHaveCount(10);
  const frame = (await brief(page).boundingBox())!;
  for (let index = 0; index < 10; index++) {
    const box = (await chips.nth(index).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
  }
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth <=
        document.documentElement.clientWidth
    ),
  ).toBe(true);
  await expect(chips.nth(4)).toContainText("Issue #104");
  await still(page, "task-brief-ten-chips");
});

test("a chip is reached with Tab and opens its card with Enter", async ({ page }) => {
  await wideWindow(page);
  await open(page, taggedBrief());
  await fitWindow(page);
  const first = brief(page).getByRole("button", { name: /GitHub issue #88/ });
  await expect(async () => {
    await first.focus();
    await expect(first).toBeFocused({ timeout: 500 });
  }).toPass();
  await still(page, "task-brief-chip-focus");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("What the agent got");
  await still(page, "task-brief-chip-card-keyboard");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(
    brief(page).getByRole("button", { name: /Jira issue SHOP-381/ }),
  ).toBeFocused();
});

test("every kind of chip opens its own card", async ({ page }) => {
  await wideWindow(page);
  await open(page, taggedBrief());
  await fitWindow(page);
  for (
    const [name, kind] of [
      [/GitHub issue #88/, "github-issue"],
      [/Jira issue SHOP-381/, "jira-no-access"],
      [/Linear issue NW-163/, "linear-unavailable"],
      [/Skill review-checklist/, "skill"],
      [/MCP server Docs search/, "mcp"],
    ] as const
  ) {
    await brief(page).getByRole("button", { name }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await still(page, `task-brief-card-${kind}`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("a tagged brief locked by a run keeps its chips and says why", async ({ page }) => {
  await wideWindow(page);
  const state = await open(page, taggedBrief());
  await editBrief(page).click();
  await startRunElsewhere(page, state);
  await expect(brief(page).getByRole("alert")).toBeVisible();
  const editor = brief(page).getByRole("textbox", { name: "Brief" });
  await expect(editor.getByRole("button")).toHaveCount(5);
  await expect(editor).not.toBeEditable();
  await expect(brief(page)).not.toContainText(
    "Links and tags stay as they were sent",
  );
  await still(page, "task-brief-chips-locked");
});

test("a long brief counts its characters from 18,000 and stops at 20,000", async ({ page }) => {
  await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  const field = brief(page).getByLabel("Brief");
  await field.fill("b".repeat(17_999));
  await expect(brief(page).getByText(/characters$/)).toHaveCount(0);
  await field.fill("b".repeat(18_000));
  await expect(brief(page).getByText("18,000 of 20,000 characters"))
    .toBeVisible();
  await field.fill("b".repeat(20_001));
  await expect(brief(page).getByText("20,000 of 20,000 characters"))
    .toBeVisible();
  await still(page, "task-brief-counter");
});

test("on a short window pressing Edit shows the whole form, Save included", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  const box = await saveBrief(page).boundingBox();
  await expect(brief(page).getByLabel("Title")).toBeInViewport({ ratio: 1 });
  await expect(saveBrief(page)).toBeInViewport({ ratio: 1 });
  expect(
    await saveBrief(page).evaluate((save) => {
      const at = save.getBoundingClientRect();
      return save.contains(
        document.elementFromPoint(at.x + at.width / 2, at.bottom - 4),
      );
    }),
    JSON.stringify(box),
  ).toBe(true);
});

test("on a short window a refused save keeps its reason and Save in view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("My words.");
  state.taskPatchStatus = 412;
  await saveBrief(page).click();
  await expect(
    brief(page).getByText("Someone changed this task", { exact: false }),
  ).toBeInViewport({ ratio: 1 });
  await expect(saveBrief(page)).toBeInViewport({ ratio: 1 });
});

test("an empty title is said under Title and nothing is sent", async ({ page }) => {
  const state = await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  await brief(page).getByLabel("Title").fill("   ");
  await saveBrief(page).click();
  await expect(brief(page).getByText("Enter a title.")).toBeVisible();
  expect(state.patches).toHaveLength(0);
  await brief(page).getByRole("button", { name: "Cancel" }).click();
  await expect(brief(page)).toContainText(
    "Choose a repository and check the worker toolchain.",
  );
});

test("a draft with no brief offers to write one", async ({ page }) => {
  await open(
    page,
    world({ canWrite: true, task: { ...baseTask, description: "" } }),
  );
  await expect(brief(page)).toContainText("No brief yet.");
  await editBrief(page).click();
  await expect(brief(page).getByLabel("Brief")).toHaveValue("");
});

test("a running run leaves the plan closed, and a plan the reader opened stays open when the run ends", async ({ page }) => {
  await openRun(page, "running", { revisions: world().revisions });
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("running")]) }),
  );
  await page.route(
    `**/v1/runs/${runId}/requests/mine`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  for (
    const empty of [
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      `**/v1/runs/${runId}/checks*`,
      `**/v1/runs/${runId}/reviews*`,
      `**/v1/runs/${runId}/delivery-decisions*`,
      `**/v1/runs/${runId}/route-continuations`,
    ]
  ) await page.route(empty, (route) => route.fulfill({ json: page_([]) }));
  await page.reload();
  await expect(conversation(page)).toBeVisible();
  await expect(planCard(page)).toHaveJSProperty("open", false);
  await planCard(page).locator("summary").click();
  await expect(planCard(page)).toHaveJSProperty("open", true);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: runFixture("completed") }),
  );
  await page.waitForResponse(
    async (response) =>
      response.url().endsWith(`/v1/runs/${runId}`) &&
      (await response.json()).status === "completed",
  );
  await page.evaluate(() =>
    new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    )
  );
  await expect(planCard(page)).toHaveJSProperty("open", true);
  await still(page, "plan-open-after-run-ended");
});

const planOpeningCauses: {
  cause: string;
  state: () => World;
  still: string;
}[] = [
  {
    cause: "a decision waiting for approval",
    state: () => world({ questions: [] }),
    still: "plan-opened-by-approval",
  },
  {
    cause: "an open question",
    state: () => world({ approvals: [] }),
    still: "plan-opened-by-question",
  },
  {
    cause: "a failed read",
    state: () => world({ sectionsStatus: 500, approvals: [], questions: [] }),
    still: "plan-opened-by-failed-read",
  },
];
for (const opening of planOpeningCauses) {
  test(`the Plan opens on its own for ${opening.cause}`, async ({ page }) => {
    await open(page, opening.state());
    await expect(planCard(page)).toHaveJSProperty("open", true);
    await still(page, opening.still);
  });
}

test("the Plan stays closed when nothing needs a person", async ({ page }) => {
  await open(page, world({ approvals: [], questions: [] }));
  await expect(planCard(page)).toBeAttached();
  await expect(planCard(page)).toHaveJSProperty("open", false);
});

test(
  "at 1280x533 in dark the Plan decisions stay reachable",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "a phone has no 1280 window",
    );
    await page.setViewportSize({ width: 1280, height: 533 });
    await open(page);
    await showPlan(page);
    const decisions = [
      approve(page, 3),
      page.getByRole("button", { name: "Request changes", exact: true }),
      page.getByRole("button", { name: "Reject", exact: true }),
    ];
    for (const decision of decisions) {
      await decision.scrollIntoViewIfNeeded();
      await expect(decision).toBeInViewport({ ratio: 1 });
    }
    await windowStill(page, "plan-decisions-1280x533");
  },
);

async function startRunElsewhere(page: Page, state: World) {
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("running")]) }),
  );
  await page.route(
    `**/v1/runs/${runId}/requests`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  for (const read of ["checks", "reviews", "delivery-decisions"]) {
    await page.route(
      `**/v1/runs/${runId}/${read}*`,
      (route) => route.fulfill({ json: page_([]) }),
    );
  }
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: runFixture("running") }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: page_([stepFixture]) }),
  );
  state.task = { ...state.task, status: "active", currentRunId: runId };
  state.taskPatchStatus = 412;
  await saveBrief(page).click();
}

test("a run starting while editing keeps the typed brief and can move it to the message box", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await open(page, world({ canWrite: true }));
  const message = page.getByRole("textbox", { name: "Message this task" });
  await message.fill("Already here.");
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("Retry twice.");
  await startRunElsewhere(page, state);
  await expect(brief(page).getByRole("alert")).toContainText(
    "A run started, so the title and brief can't change now. This run uses the saved brief.",
  );
  await expect(brief(page).getByLabel("Brief")).toHaveValue("Retry twice.");
  await expect(brief(page).getByLabel("Brief")).not.toBeEditable();
  await expect(brief(page).getByLabel("Title")).not.toBeEditable();
  await expect(saveBrief(page)).toHaveCount(0);
  await expect(brief(page).getByRole("alert")).toBeInViewport({ ratio: 1 });
  await still(page, "task-brief-run-started");
  await brief(page).getByRole("button", { name: "Move to message box" })
    .click();
  await expect(message).toHaveValue("Already here.\n\nRetry twice.");
  await expect(message).toBeFocused();
  await expect(page.getByLabel("Agent", { exact: true })).toBeChecked();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(editBrief(page)).toHaveCount(0);
  expect(state.sent).toHaveLength(0);
});

test("a run starting under an untouched brief offers only Discard", async ({ page }) => {
  const state = await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  await startRunElsewhere(page, state);
  await expect(brief(page).getByRole("alert")).toBeVisible();
  await expect(
    brief(page).getByRole("button", { name: "Move to message box" }),
  ).toHaveCount(0);
  await brief(page).getByRole("button", { name: "Discard" }).click();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(editBrief(page)).toHaveCount(0);
});

test("once the last run has ended a writer edits the brief, saves it and cancels another edit", async ({ page }) => {
  const state = await openRun(page, "completed", { canWrite: true });
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("Rerun with the edited brief.");
  await saveBrief(page).click();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(brief(page)).toContainText("Rerun with the edited brief.");
  expect(state.patches).toHaveLength(1);
  expect(state.patches[0]!.body).toMatchObject({
    description: "Rerun with the edited brief.",
  });
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("Never saved.");
  await brief(page).getByRole("button", { name: "Cancel", exact: true })
    .click();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  await expect(brief(page)).toContainText("Rerun with the edited brief.");
  await expect(brief(page)).not.toContainText("Never saved.");
  expect(state.patches).toHaveLength(1);
});

test("a live run keeps the brief locked", async ({ page }) => {
  await openRun(page, "running", { canWrite: true });
  await expect(brief(page)).toBeVisible();
  await expect(editBrief(page)).toHaveCount(0);
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
});

test("on a short window a missing title takes focus and Save stays in view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  await brief(page).getByLabel("Title").fill("");
  await brief(page).getByLabel("Brief").focus();
  await saveBrief(page).click();
  await expect(brief(page).getByLabel("Title")).toBeFocused();
  await expect(brief(page).getByText("Enter a title.")).toBeInViewport({
    ratio: 1,
  });
  await expect(brief(page).getByLabel("Title")).toBeInViewport({ ratio: 1 });
  await expect(saveBrief(page)).toBeInViewport({ ratio: 1 });
  await still(page, "task-brief-title-required");
});

test("editing goes once a run starts, and for a reader", async ({ page }) => {
  await open(
    page,
    world({ canWrite: true, task: { ...baseTask, status: "active" } }),
  );
  await expect(brief(page)).toContainText("Choose a repository");
  await expect(editBrief(page)).toHaveCount(0);
});

test("a reader is offered no edit", async ({ page }) => {
  await open(page);
  await expect(brief(page)).toContainText("Choose a repository");
  await expect(editBrief(page)).toHaveCount(0);
});

test("someone else's change keeps your text and asks before replacing", async ({ page }) => {
  const state = await open(page, world({ canWrite: true }));
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("My words.");
  state.task = { ...state.task, description: "Their words.", version: 4 };
  state.taskPatchStatus = 412;
  await saveBrief(page).click();
  await expect(brief(page)).toContainText(
    "Someone changed this task while you were editing. Your text is still here. Save to replace their version, or Cancel to see it.",
  );
  await expect(brief(page).getByLabel("Brief")).toHaveValue("My words.");
  state.taskPatchStatus = 200;
  await saveBrief(page).click();
  await expect(brief(page).getByRole("textbox")).toHaveCount(0);
  expect(state.patches.at(-1)?.ifMatch).toBe('"v4"');
  await expect(brief(page)).toContainText("My words.");
});

test("a failed save says so and keeps the form", async ({ page }) => {
  await open(page, world({ canWrite: true, taskPatchStatus: 500 }));
  await editBrief(page).click();
  await brief(page).getByLabel("Brief").fill("My words.");
  await saveBrief(page).click();
  await expect(brief(page)).toContainText(
    "Bakery could not save your changes. Try again.",
  );
  await expect(brief(page).getByLabel("Brief")).toHaveValue("My words.");
});

test("a phone opens every tool from one header button", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const tools = page.locator('[data-ui-region="tool-buttons"]');
  await expect(tools).toHaveAccessibleName("Tools");
  const box = await tools.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await tools.click();
  await expect(
    page.locator('[data-ui-region="tool-panel"]').getByRole("tab"),
  ).toHaveCount(8);
});

test("a phone shows the whole title and one line of where it lives", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const title =
    "Add repository onboarding for every team that imports a repository from GitHub";
  const repositoryName = "onboarding-web-application";
  const repositoryOwner = "example-organization-with-a-long-name";
  const applicationName = "Storefront and checkout services";
  const dates = {
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
  };
  await page.route(
    `**/v1/applications/${applicationId}`,
    (route) =>
      route.fulfill({
        json: {
          ...dates,
          id: applicationId,
          slug: "storefront",
          name: applicationName,
          description: "",
        },
      }),
  );
  await page.route(
    `**/v1/repositories/${repositoryId}`,
    (route) =>
      route.fulfill({
        json: {
          ...dates,
          id: repositoryId,
          applicationId,
          slug: "web",
          integrationConnectionId: "00000000-0000-4000-8000-000000000007",
          providerRepoId: "1",
          owner: repositoryOwner,
          name: repositoryName,
          defaultBranch: "main",
          activeProfileId: profileId,
        },
      }),
  );
  await open(page, world({ task: { ...baseTask, title } }));
  const heading = page.locator(
    '[data-ui-region="task-conversation"] > header h1',
  );
  await expect(heading).toHaveText(title);
  expect(
    await heading.evaluate((element) =>
      element.scrollWidth <= element.clientWidth + 1 &&
      element.scrollHeight <= element.clientHeight + 1 &&
      element.getBoundingClientRect().bottom <=
        element.closest("header")!.getBoundingClientRect().bottom + 1
    ),
  ).toBe(true);
  const where = page.locator('[data-slot="task-subtitle"]');
  const context = where.locator("span");
  await expect(context).toHaveAttribute(
    "title",
    `${applicationName} · ${repositoryOwner}/${repositoryName}`,
  );
  expect(
    await context.evaluate((element, name) => {
      const text = element.firstChild as Text;
      const start = text.data.indexOf(name);
      if (start < 0) return false;
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + name.length);
      const repository = range.getBoundingClientRect();
      const subtitle = element.getBoundingClientRect();
      return repository.left >= subtitle.left &&
        repository.right <= subtitle.right &&
        element.scrollHeight <= element.clientHeight + 1;
    }, repositoryName),
  ).toBe(true);
  await still(page, "task-header-phone");
});

test("the draft persists across reload and is never sent until Send", async ({ page }) => {
  const state = await open(page);
  const box = page.getByRole("textbox", { name: "Message this task" });
  await box.fill("A private thought");
  await still(page, "task-message-agent-default");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message this task" }))
    .toHaveValue("A private thought");
  expect(state.sent).toHaveLength(0);
  const stored = await page.evaluate(
    (key) => localStorage.getItem(key),
    draftKey,
  );
  expect(stored).toContain("A private thought");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("A private thought").last()).toBeVisible();
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0].body).toMatchObject({
    body: "A private thought",
    intent: "agent_request",
  });
  expect(state.sent[0].key).toBe(state.sent[0].body.clientMessageId);
  await expect(page.getByRole("textbox", { name: "Message this task" }))
    .toHaveValue("");
});

test("with no machine connected the task says so above the message box and Start agent waits", async ({ page }) => {
  const state = world();
  await mockWorld(page, state);
  await page.route(
    "**/v1/workers?*",
    (route) => route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([presetRead({
        id: "fixed-coding",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: {
          minimumBudgetLimitUsd: null,
          status: "ready",
          reasons: [],
        },
      })]),
    }));
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await page.getByRole("radio", { name: "New run" }).click();
  const banner = page.locator("[data-ui-region='no-machine']");
  await expect(banner).toContainText(
    "No machine is connected, so the agent cannot start.",
  );
  await expect(banner.getByRole("link", { name: "Add a machine" }))
    .toHaveAttribute("href", "/machines/new");
  await expect(page.getByRole("button", { name: "Start agent", exact: true }))
    .toBeDisabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  const link = (await banner.getByRole("link").boundingBox())!;
  expect(link.height, "the link sits in the line").toBeLessThan(24);
  const start = (await page.getByRole("button", { name: "Start agent" })
    .boundingBox())!;
  const run = (await page.getByRole("radio", { name: "New run" })
    .boundingBox())!;
  if ((page.viewportSize()?.width ?? 0) < 640) {
    expect(
      start.y + start.height,
      "Start agent sits above the switcher row on a phone",
    ).toBeLessThanOrEqual(run.y);
    const card = (await page.locator("[data-run-dock='startFields']")
      .boundingBox())!;
    expect(
      card.x + card.width - (start.x + start.width),
      "Start agent keeps to the right edge",
    ).toBeLessThan(24);
  } else {
    expect(
      Math.abs(start.y + start.height / 2 - (run.y + run.height / 2)),
      "Start agent shares the switcher row",
    ).toBeLessThan(4);
  }
  await page.mouse.move(5, 5);
  await still(page, "task-start-agent-no-machine");
  expect(state.sent).toHaveLength(0);
});

test("the typed message is still there after New run and back to the message", async ({ page }) => {
  await openStartRun(page, { status: "ready", reasons: [] });
  const field = page.locator("#task-message-field");
  await expect(field).toBeHidden();
  await page.getByRole("radio", { name: "Agent", exact: true }).click();
  await field.fill("Remember the driver note");
  await page.getByRole("radio", { name: "New run" }).click();
  await expect(field).toBeHidden();
  await expect(field).toHaveValue("Remember the driver note");
  await page.getByRole("radio", { name: "Agent", exact: true }).click();
  await expect(field).toBeVisible();
  await expect(field).toHaveValue("Remember the driver note");
});

test("the typed message is still there after the new run starts", async ({ page }) => {
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  const runs: unknown[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: runFixture("running") });
  });
  const field = page.locator("#task-message-field");
  await page.getByRole("radio", { name: "Agent", exact: true }).click();
  await field.fill("Keep this note");
  await page.getByRole("radio", { name: "New run" }).click();
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({ presetId: "fixed-coding" });
  await expect(field).toHaveValue("Keep this note");
});

test("the New run form sends the typed request with the run", async ({ page }) => {
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  const runs: Record<string, unknown>[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: runFixture("running") });
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await page.getByRole("textbox", { name: "What should this run do?" }).fill(
    "  Add a retry to the uploader  ",
  );
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({ request: "Add a retry to the uploader" });
});

test("the New run form sends no request when the box is empty", async ({ page }) => {
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  const runs: Record<string, unknown>[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: runFixture("running") });
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).not.toHaveProperty("request");
});

test("Agent sends an agent request", async ({ page }) => {
  const state = await open(page);
  await page.getByLabel("Agent", { exact: true }).check({ force: true });
  await page.getByRole("textbox", { name: "Message this task" }).fill(
    "Draft a plan",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(state.sent[0].body).toMatchObject({ intent: "agent_request" });
});

test("an unknown send outcome retries the same message id once", async ({ page }) => {
  const state = world();
  state.sendReply = (route, attempt) =>
    attempt === 1
      ? route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        json: problem(503, "UNAVAILABLE", true),
      })
      : route.fulfill({
        status: 201,
        json: message(40, "user", "Resilient"),
      });
  await open(page, state);
  await page.getByRole("textbox", { name: "Message this task" }).fill(
    "Resilient",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("send outcome is unknown")).toBeVisible();
  await page.getByRole("button", { name: "Retry send" }).click();
  await expect.poll(() => state.sent.length).toBe(2);
  expect(state.sent[1].key).toBe(state.sent[0].key);
  expect(state.sent[1].body.clientMessageId).toBe(
    state.sent[0].body.clientMessageId,
  );
});

test("queued and active turns show status and cancel is bound to the version", async ({ page }) => {
  const state = world({ turns: [turn("queued")] });
  await open(page, state);
  await expect(page.locator('[data-ui-region="turn-status"]')).toContainText(
    "Agent turn queued",
  );
  state.turns = [turn("active")];
  await expect(page.locator('[data-ui-region="turn-status"]')).toContainText(
    "The agent is working",
    { timeout: 10_000 },
  );
  await page.getByRole("button", { name: "Cancel turn" }).click();
  await expect.poll(() => state.cancels.length).toBe(1);
  expect(state.cancels[0].ifMatch).toBe('"v4"');
  await expect(page.locator('[data-ui-region="turn-status"]')).toContainText(
    "Cancel requested",
  );
});

test("a failed turn shows its failure", async ({ page }) => {
  await open(
    page,
    world({
      turns: [turn("failed", {
        failure: {
          type: "about:blank",
          title: "Failed",
          status: 500,
          detail: "No coordinator agent harness is configured",
          code: "coordinator_unavailable",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      })],
    }),
  );
  await expect(page.getByText("No coordinator agent harness is configured"))
    .toBeVisible();
});

const staleFailure = () =>
  turn("failed", {
    finishedAt: stamp(6),
    updatedAt: stamp(6),
    failure: {
      type: "about:blank",
      title: "Failed",
      status: 500,
      detail:
        "None of your agents can answer chat. Add a Claude Code agent to answer",
      code: "coordinator_harness_unsupported",
      requestId: "00000000-0000-4000-8000-000000000110",
      traceId: "00000000-0000-4000-8000-000000000111",
      retryable: false,
    },
  });

test("a run that starts after a failed turn clears the failure line", async ({ page }) => {
  await openRun(page, "running", { turns: [staleFailure()] }, [stepFixture], {
    createdAt: stamp(8),
    startedAt: stamp(9),
  });
  await expect(page.getByText("The last agent turn failed")).toHaveCount(0);
});

test("a failed turn newer than the run still shows its failure", async ({ page }) => {
  await openRun(page, "running", { turns: [staleFailure()] }, [stepFixture], {
    createdAt: stamp(1),
    startedAt: stamp(2),
  });
  await expect(page.getByText("The last agent turn failed")).toBeVisible();
  await expect(
    page.getByText(
      "None of your agents can answer chat. Add a Claude Code agent to answer",
    ),
  ).toBeVisible();
  await expect(page.getByText("claude_code harness")).toHaveCount(0);
});

test("a refused turn shows the no-agent guidance in the chat too", async ({ page }) => {
  await open(page, world({ turns: [staleFailure()] }));
  await expect(
    page.getByText(
      "None of your agents can answer chat. Add a Claude Code agent to answer",
    ).first(),
  ).toBeVisible();
  await expect(page.getByText("claude_code harness")).toHaveCount(0);
});

test("an agent turn answered by the next agent shows one muted line above the answer", async ({ page }) => {
  await page.setViewportSize(
    (page.viewportSize()?.width ?? 1280) <= 743
      ? { width: 390, height: 844 }
      : { width: 1440, height: 900 },
  );
  await open(
    page,
    world({
      messages: [
        message(1, "user", "What is left on this task?"),
        {
          ...message(
            2,
            "system",
            "Codex agent can't answer here, so Claude Code answered.",
          ),
          intent: "agent_output",
        },
        message(3, "assistant", "Only the docs are left."),
      ],
      turns: [turn("completed", { finishedAt: stamp(3) })],
      revisions: [],
      approvals: [],
      questions: [],
    }),
  );
  const line = page.locator('article[data-variant="system"]', {
    hasText: "Codex agent can't answer here, so Claude Code answered.",
  });
  await expect(line).toHaveCount(1);
  await expect(page.getByText("Only the docs are left.")).toBeVisible();
  await expect(page.getByText("The last agent turn failed")).toHaveCount(0);
  await expect(page.getByText("Change below")).toHaveCount(0);
  await page.getByText("Only the docs are left.").scrollIntoViewIfNeeded();
  await windowStill(page, "task-conversation-answerer-fallback");
});

test("a successful turn after a failed one clears the failure line", async ({ page }) => {
  await open(
    page,
    world({
      turns: [
        turn("completed", {
          id: "00000000-0000-4000-8000-000000000302",
          finishedAt: stamp(9),
          createdAt: stamp(8),
          updatedAt: stamp(9),
        }),
        staleFailure(),
      ],
    }),
  );
  await expect(page.getByText("The last agent turn failed")).toHaveCount(0);
});

const noAnsweringAgentTurn = () =>
  turn("failed", {
    failure: {
      type: "about:blank",
      title: "Conversation agent is not configured",
      status: 409,
      detail: "No enabled coordinator agent version is available.",
      code: "coordinator_unconfigured",
      requestId: "00000000-0000-4000-8000-000000000110",
      traceId: "00000000-0000-4000-8000-000000000111",
      retryable: false,
    },
  });

const BAR_AGENTS = [
  {
    agentId: "00000000-0000-4000-8000-000000000401",
    name: "Drafting agent",
    state: "ready",
    model: "gpt-6.2-sol",
    answersChat: true,
  },
  {
    agentId: "00000000-0000-4000-8000-000000000402",
    name: "Old drafter",
    state: "turned_off",
    model: null,
    answersChat: false,
  },
  {
    agentId: "00000000-0000-4000-8000-000000000403",
    name: "Codex agent",
    state: "ready",
    model: "gpt-6-luna",
    answersChat: false,
  },
];

async function mockAnsweringDefaults(page: Page) {
  const puts: Record<string, unknown>[] = [];
  await page.route(
    "**/v1/agent-defaults/options*",
    (route) => route.fulfill({ json: { items: BAR_AGENTS, nextCursor: null } }),
  );
  await page.route("**/v1/agent-defaults", (route) => {
    if (route.request().method() === "PUT") {
      puts.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({
        json: {
          writer: null,
          reviewer: null,
          answering: BAR_AGENTS[0],
          answerer: BAR_AGENTS[0],
          version: 2,
        },
      });
    }
    return route.fulfill({
      json: {
        writer: null,
        reviewer: null,
        answering: null,
        answerer: null,
        version: 1,
      },
    });
  });
  return puts;
}

test("a turn that no agent could answer lets an administrator choose one in the bar", async ({ page }) => {
  if ((page.viewportSize()?.width ?? 0) > 743) {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  const puts = await mockAnsweringDefaults(page);
  await open(page, world({ turns: [noAnsweringAgentTurn()], role: "admin" }));
  await expect(page.getByText("No agent answers questions here yet"))
    .toBeVisible();
  await expect(
    page.getByText(
      "Choose the agent that answers chat questions. It reads the task and doesn't change code.",
    ),
  ).toBeVisible();
  await expect(page.getByText("The last agent turn failed")).toHaveCount(0);
  await still(page, "task-conversation-no-answerer-admin");
  await page.getByRole("button", { name: "Choose an agent" }).click();
  const choice = page.getByRole("combobox", { name: "Answering agent" });
  await expect(
    choice.getByRole("option", { name: "Drafting agent · gpt-6.2-sol" }),
  )
    .toBeAttached();
  await expect(choice.getByRole("option", { name: /Codex agent/ }))
    .toHaveCount(0);
  await choice.selectOption(BAR_AGENTS[0].agentId);
  if ((page.viewportSize()?.width ?? 0) > 743) {
    await expect(page.getByRole("dialog", { name: "Answering agent" }))
      .toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("link", { name: "More in Default agents" }))
      .toBeInViewport({ ratio: 1 });
    await windowStill(page, "task-conversation-no-answerer-popover");
  }
  await still(page, "task-conversation-no-answerer-picker");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0]).toEqual({
    writerAgentId: null,
    reviewerAgentId: null,
    answeringAgentId: BAR_AGENTS[0].agentId,
  });
});

test("a turn that no agent could answer tells a member to ask an administrator", async ({ page }) => {
  await open(
    page,
    world({ turns: [noAnsweringAgentTurn()], role: "developer" }),
  );
  await expect(page.getByText("No agent answers questions here yet"))
    .toBeVisible();
  await expect(
    page.getByText(
      "Ask an organization administrator to choose one in Settings, Default agents.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose an agent" }))
    .toHaveCount(0);
  await still(page, "task-conversation-no-answerer-member");
});

test("approve sends the exact approval id and version", async ({ page }) => {
  const state = await open(page);
  await showPlan(page);
  await approve(page, 3).click();
  await expect.poll(() => state.decisions.length).toBe(1);
  expect(state.decisions[0].id).toBe(approval(3).id);
  expect(state.decisions[0].body).toEqual({
    decision: "approve",
    expectedVersion: 7,
  });
  await expect(page.getByText("You approved plan, version 3")).toBeVisible();
  await expect(approve(page, 3)).toHaveCount(0);
});

test("Start run right after approving still carries the approval id", async ({ page }) => {
  const state = world();
  await mockWorld(page, state);
  // The start form reads the approval id from the approvals list. Hold that
  // read after the decision so a start before it lands would send no id.
  let holdApprovals = false;
  await page.route("**/v1/approvals*", async (route) => {
    if (holdApprovals) await new Promise((done) => setTimeout(done, 1_500));
    return route.fallback();
  });
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([{
        id: "fixed-coding",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: {
          minimumBudgetLimitUsd: null,
          status: "ready",
          reasons: [],
        },
      }].map((preset) => presetRead(preset))),
    }));
  const runs: Record<string, unknown>[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: problem(409, "STATE_CONFLICT") });
  });
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await showPlan(page);
  holdApprovals = true;
  await approve(page, 3).click();
  await expect(page.getByText("You approved plan, version 3")).toBeVisible();
  const start = page.getByRole("button", { name: "Start agent", exact: true });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({ approvalId: approval(3).id });
});

test("the run started after the plan is approved keeps the workflow, agent and machine chosen with Plan first (#2271)", async ({ page }) => {
  const agentId = "00000000-0000-4000-8000-000000000431";
  const workerHostId = "00000000-0000-4000-8000-000000000432";
  const state = world();
  state.task = {
    ...state.task,
    approvalPolicy: {
      plan: "human_approval",
      presetId: "fixed-coding-reviewed",
      agentId,
      workerHostId,
    },
  };
  await mockWorld(page, state);
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_(
        [
          { id: "fixed-coding", nameKey: "workflowPresets.fixedCoding.name" },
          {
            id: "fixed-coding-reviewed",
            nameKey: "workflowPresets.fixedCodingReviewed.name",
          },
        ].map(({ id, nameKey }) =>
          presetRead({
            id,
            revision: 1,
            digest: "a".repeat(64),
            nameKey,
            steps: [{ id: "implement", uses: "harness.implement" }],
            acceptsTarget: false,
            defaultBudgetLimitUsd: "5.00",
            availability: {
              minimumBudgetLimitUsd: null,
              status: "ready",
              reasons: [],
            },
          })
        ),
      ),
    }));
  const runs: Record<string, unknown>[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: problem(409, "STATE_CONFLICT") });
  });
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("You approved plan, version 3")).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "fixed-coding-reviewed",
  );
  const start = page.getByRole("button", { name: "Start agent", exact: true });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).toMatchObject({
    presetId: "fixed-coding-reviewed",
    approvalId: approval(3).id,
    agentId,
    workerHostId,
  });
});

test("request changes needs a comment and sends it with the decision", async ({ page }) => {
  const state = await open(page);
  await showPlan(page);
  await page.getByRole("button", { name: "Request changes", exact: true })
    .click();
  const send = page.getByRole("button", { name: "Send change request" });
  await expect(send).toBeDisabled();
  await page.getByRole("textbox", { name: "What should change?" }).fill(
    "Split step two",
  );
  await send.click();
  await expect.poll(() => state.decisions.length).toBe(1);
  expect(state.decisions[0].body).toEqual({
    decision: "request_changes",
    comment: "Split step two",
    expectedVersion: 7,
  });
});

test("an accepted change request closes the form and the next revision is decidable", async ({ page }) => {
  const state = await open(page);
  await showPlan(page);
  await page.getByRole("button", { name: "Request changes", exact: true })
    .click();
  await page.getByRole("textbox", { name: "What should change?" }).fill(
    "Split step two",
  );
  await page.getByRole("button", { name: "Send change request" }).click();
  await expect.poll(() => state.decisions.length).toBe(1);
  await expect(page.getByRole("textbox", { name: "What should change?" }))
    .toHaveCount(0);
  // The agent answers the change request with a newer revision.
  state.revisions = [revision(3, "superseded"), revision(4)];
  state.approvals = [
    approval(3, {
      status: "superseded",
      decision: "request_changes",
      version: 8,
    }),
    approval(4, { version: 2 }),
  ];
  await expect(plan(page)).toContainText("Plan, version 4", {
    timeout: 15_000,
  });
  await expect(approve(page, 4)).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Request changes", exact: true }),
  )
    .toBeEnabled();
  await expect(page.getByRole("textbox", { name: "What should change?" }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send change request" }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Keep reviewing" }))
    .toHaveCount(0);
});

const rejectDialog = (page: Page) => page.getByRole("alertdialog");

test("reject asks first; cancelling records nothing, confirming records the decision", async ({ page }) => {
  const state = await open(page);
  await showPlan(page);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(rejectDialog(page)).toContainText("Reject this plan?");
  await rejectDialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(rejectDialog(page)).toHaveCount(0);
  expect(state.decisions).toHaveLength(0);
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await rejectDialog(page).getByRole("button", { name: "Reject", exact: true })
    .click();
  await expect.poll(() => state.decisions.length).toBe(1);
  expect(state.decisions[0].body).toEqual({
    decision: "reject",
    expectedVersion: 7,
  });
  await expect(page.getByText("You rejected plan, version 3")).toBeVisible();
});

test("approving an obsolete revision is refused with a conflict and the new revision shows", async ({ page }) => {
  const state = world();
  state.decideReply = (route) => {
    // Someone requested changes; a newer revision replaced this one.
    state.revisions = [revision(3, "superseded"), revision(4)];
    state.approvals = [
      approval(3, { status: "superseded", version: 8 }),
      approval(4, { version: 2 }),
    ];
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problem(409, "STATE_CONFLICT"),
    });
  };
  await open(page, state);
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("Plan, version 3 is out of date")).toBeVisible();
  await expect(plan(page)).toContainText("Plan, version 4");
  await expect(approve(page, 3)).toHaveCount(0);
  await expect(approve(page, 4)).toBeEnabled();
  await approve(page, 4).click();
  await expect.poll(() => state.decisions.length).toBe(2);
  expect(state.decisions[1].id).toBe(approval(4).id);
  expect(state.decisions[1].body).toMatchObject({ expectedVersion: 2 });
});

test("an expired approval says so, and Approve again decides it", async ({ page }) => {
  const state = world();
  state.approvals = [
    approval(3, {
      status: "expired",
      decision: "approve",
      decidedBy: principalId,
      decidedAt: stamp(13),
      expiresAt: new Date(Date.parse(stamp(12)) + 7 * 86_400_000).toISOString(),
    }),
  ];
  await open(page, state);
  await showPlan(page);
  await expect(plan(page)).toContainText("Approval expired");
  await expect(plan(page)).toContainText("You approved version 3 on");
  await expect(plan(page)).toContainText(
    "An approval lasts 7 days, and no run started in that time.",
  );
  await expect(approve(page, 3)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject", exact: true }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Request changes" }))
    .toHaveCount(0);
  await page.getByRole("button", { name: "Approve again" }).click();
  await expect.poll(() => state.decisions.length).toBe(1);
  expect(state.decisions[0].id).toBe(approval(3).id);
  expect(state.decisions[0].body).toEqual({
    decision: "approve",
    expectedVersion: 7,
  });
  await expect(page.getByText("You approved plan, version 3")).toBeVisible();
});

test("an expired request nobody decided says so and offers Approve again", async ({ page }) => {
  const state = world();
  state.approvals = [
    approval(3, {
      status: "expired",
      expiresAt: new Date(Date.parse(stamp(12)) + 7 * 86_400_000).toISOString(),
    }),
  ];
  await open(page, state);
  await showPlan(page);
  await expect(plan(page)).toContainText(
    "Nobody decided version 3 in time. An approval request lasts 7 days.",
  );
  await expect(page.getByRole("button", { name: "Approve again" }))
    .toBeEnabled();
});

test("a person who may not decide sees no decision buttons and why", async ({ page }) => {
  const state = world();
  state.approvals = [approval(3, { mayDecide: false })];
  await open(page, state);
  await showPlan(page);
  await expect(plan(page)).toContainText(
    "Waiting for a developer on this task.",
  );
  await expect(approve(page, 3)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Request changes" }))
    .toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject", exact: true }))
    .toHaveCount(0);
});

const refusals: readonly {
  readonly name: string;
  readonly status: number;
  readonly code: string;
  readonly reason?: string;
  readonly after: (state: World) => void;
  readonly text: string;
}[] = [
  {
    name: "already decided",
    status: 409,
    code: "STATE_CONFLICT",
    reason: "approval_decided",
    after: (state) => {
      state.approvals = [
        approval(3, {
          status: "answered",
          decision: "approve",
          decidedBy: otherPrincipalId,
          version: 8,
        }),
      ];
    },
    text: "already decided this: Approved.",
  },
  {
    name: "a newer version",
    status: 409,
    code: "STATE_CONFLICT",
    reason: "approval_superseded",
    after: (state) => {
      state.revisions = [revision(3, "superseded"), revision(4)];
      state.approvals = [
        approval(3, { status: "superseded", version: 8 }),
        approval(4, { version: 2 }),
      ];
    },
    text: "There is a newer version. It is shown now.",
  },
  {
    name: "withdrawn",
    status: 409,
    code: "STATE_CONFLICT",
    reason: "approval_revoked",
    after: (state) => {
      state.approvals = [approval(3, { status: "revoked", version: 8 })];
    },
    text: "This request was withdrawn. Nothing waits for a decision.",
  },
  {
    name: "closed while deciding",
    status: 409,
    code: "STATE_CONFLICT",
    reason: "approval_unavailable",
    after: () => {},
    text:
      "This request closed while you were deciding. The current state is shown.",
  },
  {
    name: "outside the audience",
    status: 404,
    code: "RESOURCE_NOT_FOUND",
    after: () => {},
    text: "This decision is for the people on this task. Ask one of them.",
  },
];

for (const refusal of refusals) {
  test(`a refused decision says one plain sentence: ${refusal.name}`, async ({ page }) => {
    const state = world();
    state.decideReply = (route) => {
      refusal.after(state);
      return route.fulfill({
        status: refusal.status,
        contentType: "application/problem+json",
        json: problem(refusal.status, refusal.code, false, refusal.reason),
      });
    };
    await open(page, state);
    await showPlan(page);
    await approve(page, 3).click();
    await expect(plan(page)).toContainText(refusal.text);
    await expect(plan(page)).not.toContainText(
      "This plan changed before your decision was recorded",
    );
  });
}

test("an unknown decision outcome retries the same key", async ({ page }) => {
  const state = world();
  let attempts = 0;
  state.decideReply = (route) => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({
        status: 503,
        contentType: "application/problem+json",
        json: problem(503, "UNAVAILABLE", true),
      })
      : route.fulfill({
        json: approval(3, { status: "answered", decision: "approve" }),
      });
  };
  await open(page, state);
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("may not have been recorded")).toBeVisible();
  await page.getByRole("button", { name: "Retry decision" }).click();
  await expect.poll(() => state.decisions.length).toBe(2);
  expect(state.decisions[1].key).toBe(state.decisions[0].key);
});

test("an unknown outcome on revision 3 never leaks into revision 4", async ({ page }) => {
  const state = world();
  state.decideReply = (route) => {
    if (state.decisions.length > 1) {
      return route.fulfill({
        json: approval(4, { status: "answered", decision: "reject" }),
      });
    }
    return route.fulfill({
      status: 503,
      contentType: "application/problem+json",
      json: problem(503, "UNAVAILABLE", true),
    });
  };
  await open(page, state);
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("may not have been recorded")).toBeVisible();
  // A newer revision arrives while the outcome is still unknown.
  state.revisions = [revision(3, "superseded"), revision(4)];
  state.approvals = [
    approval(3, { status: "superseded", version: 8 }),
    approval(4, { version: 2 }),
  ];
  await expect(approve(page, 4)).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await rejectDialog(page).getByRole("button", { name: "Reject", exact: true })
    .click();
  await expect.poll(() => state.decisions.length).toBe(2);
  expect(state.decisions[0].id).toBe(approval(3).id);
  expect(state.decisions[1].id).toBe(approval(4).id);
  expect(state.decisions[1].body).toEqual({
    decision: "reject",
    expectedVersion: 2,
  });
  expect(state.decisions[1].key).not.toBe(state.decisions[0].key);
});

test("an unknown outcome the server applied settles to the recorded decision", async ({ page }) => {
  const state = world();
  state.decideReply = (route) => {
    // The server recorded the approval, but the reply never arrived.
    state.revisions = [revision(3, "approved")];
    state.approvals = [
      approval(3, {
        status: "answered",
        decision: "approve",
        decidedBy: principalId,
        version: 8,
      }),
    ];
    return route.fulfill({
      status: 503,
      contentType: "application/problem+json",
      json: problem(503, "UNAVAILABLE", true),
    });
  };
  await open(page, state);
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("You approved plan, version 3")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("may not have been recorded")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Retry decision" }))
    .toHaveCount(0);
  expect(state.decisions.length).toBe(1);
});

test("a change-request comment never carries into the next revision", async ({ page }) => {
  const state = await open(page);
  await showPlan(page);
  await page.getByRole("button", { name: "Request changes", exact: true })
    .click();
  await page.getByRole("textbox", { name: "What should change?" }).fill(
    "Split step two",
  );
  // A newer revision arrives before the comment is sent.
  state.revisions = [revision(3, "superseded"), revision(4)];
  state.approvals = [
    approval(3, { status: "superseded", version: 8 }),
    approval(4, { version: 2 }),
  ];
  await expect(approve(page, 4)).toBeEnabled({ timeout: 15_000 });
  await page.getByRole("button", { name: "Request changes", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "What should change?" }))
    .toHaveValue("");
  await expect(page.getByRole("button", { name: "Send change request" }))
    .toBeDisabled();
  expect(state.decisions.length).toBe(0);
});

test("an idempotency payload mismatch is an error, not an obsolete revision", async ({ page }) => {
  const state = world();
  state.decideReply = (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problem(409, "IDEMPOTENCY_PAYLOAD_MISMATCH"),
    });
  await open(page, state);
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("Plan, version 3 is out of date")).toHaveCount(
    0,
  );
  await expect(page.getByText("Your decision was not recorded")).toBeVisible();
});

test("a revision with no open approval shows no decision controls", async ({ page }) => {
  await open(page, world({ approvals: [] }));
  await expect(plan(page)).toContainText("No approval request is open");
  await expect(approve(page, 3)).toHaveCount(0);
});

test("answering a question sends the option to questions.answer", async ({ page }) => {
  const state = await open(page);
  await showPlan(page);
  const send = page.getByRole("button", { name: "Send answer" });
  await expect(send).toBeDisabled();
  // A disabled Send answer says why, under itself.
  await expect(page.getByText("Choose an answer first.")).toBeVisible();
  await page.getByLabel("Bakery only").check({ force: true });
  await expect(page.getByText("Choose an answer first.")).toHaveCount(0);
  await send.click();
  await expect.poll(() => state.answers.length).toBe(1);
  expect(state.answers[0].id).toBe(question().id);
  expect(state.answers[0].body).toEqual({ answer: { optionId: "bakery" } });
  await expect(page.getByText("Recorded answer")).toBeVisible();
  await expect(page.getByText("Bakery only").last()).toBeVisible();
});

test("a conflicting answer shows the conflict and the recorded answer", async ({ page }) => {
  const state = world();
  state.answerReply = (route) => {
    state.questions = [
      question({
        status: "answered",
        answer: { optionId: "choose" },
        version: 3,
      }),
    ];
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problem(409, "STATE_CONFLICT"),
    });
  };
  await open(page, state);
  await showPlan(page);
  await page.getByLabel("Bakery only").check({ force: true });
  await page.getByRole("button", { name: "Send answer" }).click();
  await expect(page.getByText("Someone already answered")).toBeVisible();
  await expect(page.getByText("Choose repositories").last()).toBeVisible();
  await expect(page.locator('[data-slot="question-status"]')).toHaveText(
    "Answered",
  );
});

test("planning-only toggles through tasks.update with the task version", async ({ page }) => {
  const state = await open(page);
  const toggle = await planningSwitch(page);
  await expect(toggle).not.toBeChecked();
  await toggle.check({ force: true });
  await expect.poll(() => state.patches.length).toBe(1);
  expect(state.patches[0]).toEqual({
    ifMatch: '"v3"',
    body: { planningOnly: true },
  });
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(await planningSwitch(page)).toBeChecked();
});

test("unsupported steering is explicit in the run controls while a run is active", async ({ page, isMobile }) => {
  const activeTask = {
    ...baseTask,
    status: "active",
    currentRunId: runId,
    approvalPolicy: { plan: "automatic" },
  };
  const run = {
    id: runId,
    taskId,
    workflowVersionId: "00000000-0000-4000-8000-000000000022",
    repositoryProfileId: null,
    repositoryProfileRevision: null,
    repositoryProfileDigest: null,
    observationId: null,
    observationDigest: null,
    baseSha: null,
    workspaceBaseSha: null,
    requestedBy: principalId,
    inngestRunId: null,
    // Required since #921: the run's pinned environment.
    environment: "live",
    status: "running",
    budgetLimitUsd: "10.00",
    startedAt: "2026-01-01T00:00:01.000Z",
    finishedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    version: 1,
    budgetSummary: {
      installation: null,
      run: {
        scope: "run",
        runId,
        periodStart: null,
        periodEnd: null,
        limitUsd: "10",
        reservedUsd: "0",
        settledUsd: "0",
        availableUsd: "10",
        unknownCount: 0,
      },
    },
  };
  const state = world({ task: activeTask });
  await mockWorld(page, state);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: run }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.goto(`/tasks/${taskId}`);
  await expect(
    page.getByText(
      isMobile
        ? "Run in progress. The agent reads this at its next step."
        : "A run is in progress. Your message is saved and the agent reads it at its next step.",
    ),
  ).toBeVisible();
  await expect(page.locator('[data-ui-region="steering-unsupported"]'))
    .toHaveCount(0);
  // The menu leaves out what the machine cannot do; the notice says why, once.
  await expect(page.getByText("This machine cannot pause a run.")).toHaveCount(
    0,
  );
  // Questions to the agent are still accepted and saved to the conversation.
  await page.getByRole("textbox", { name: "Message this task" }).fill(
    "How is it going?",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => state.sent.length).toBe(1);
});

test(
  "a run with no artifact draws no artifact section on the task page",
  async ({ page }) => {
    const run = {
      id: runId,
      taskId,
      workflowVersionId: "00000000-0000-4000-8000-000000000022",
      repositoryProfileId: null,
      repositoryProfileRevision: null,
      repositoryProfileDigest: null,
      observationId: null,
      observationDigest: null,
      baseSha: null,
      workspaceBaseSha: null,
      requestedBy: principalId,
      inngestRunId: null,
      // Required since #921: the run's pinned environment.
      environment: "live",
      status: "running",
      budgetLimitUsd: "10.00",
      startedAt: "2026-01-01T00:00:01.000Z",
      finishedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:01.000Z",
      version: 1,
      budgetSummary: {
        installation: null,
        run: {
          scope: "run",
          runId,
          periodStart: null,
          periodEnd: null,
          limitUsd: "10",
          reservedUsd: "0",
          settledUsd: "0",
          availableUsd: "10",
          unknownCount: 0,
        },
      },
    };
    const state = world({
      task: {
        ...baseTask,
        status: "active",
        currentRunId: runId,
        approvalPolicy: { plan: "automatic" },
      },
    });
    await mockWorld(page, state);
    await page.route(
      `**/v1/runs/${runId}`,
      (route) => route.fulfill({ json: run }),
    );
    await page.route(
      `**/v1/runs/${runId}/steps*`,
      (route) => route.fulfill({ json: page_([]) }),
    );
    await page.goto(`/tasks/${taskId}`);
    await expect(conversation(page)).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Artifact" }))
      .toHaveCount(0);
    await expect(page.getByText("This run has published no artifact yet."))
      .toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Task brief" }),
    ).toHaveCount(0);
    const levels = await page.getByRole("heading").evaluateAll((nodes) =>
      nodes.map((node) => Number(node.tagName.slice(1)))
    );
    expect(levels.length).toBeGreaterThan(0);
    for (let i = 1; i < levels.length; i++) {
      expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
    }
  },
);

test("a finished run keeps the composer open with no extra bar", async ({ page }) => {
  await open(
    page,
    world({
      task: { ...baseTask, status: "completed", currentRunId: runId },
    }),
  );
  await expect(page.locator('[data-ui-region="task-status"]')).toBeVisible();
  await expect(page.getByText("The run has finished.")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message this task" }))
    .toBeEnabled();
});

test("long transcripts page with Load earlier messages", async ({ page }) => {
  const state = world();
  await mockWorld(page, state);
  await page.route(
    `**/v1/conversations/${conversationId}/messages*`,
    (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      return route.fulfill({
        json: cursor
          ? {
            items: [message(1, "user", "Earliest message")],
            nextCursor: null,
          }
          : {
            items: [message(5, "assistant", "Latest message")],
            nextCursor: "next",
          },
      });
    },
  );
  await page.goto(`/tasks/${taskId}`);
  await expect(page.getByText("Latest message")).toBeVisible();
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await expect(page.getByText("Earliest message")).toBeVisible();
  await expect(page.getByRole("button", { name: "Load earlier messages" }))
    .toHaveCount(0);
});

test.describe("route states", () => {
  test("empty", async ({ page }) => {
    await open(
      page,
      world({ messages: [], revisions: [], approvals: [], questions: [] }),
    );
    await expect(page.getByText("No messages yet.")).toBeVisible();
    await expect(plan(page)).toHaveCount(0);
  });

  test("loading", async ({ page }) => {
    const state = world();
    await mockWorld(page, state);
    await page.route(
      `**/v1/conversations/${conversationId}/messages*`,
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.fallback();
      },
    );
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByTestId("conversation-loading")).toBeVisible();
    await expect(page.getByTestId("conversation-loading")).toHaveCount(0);
    await expect(page.getByText("Let's make onboarding")).toBeVisible();
  });

  test("the plan waits on its own while the conversation shows", async ({ page }) => {
    const state = world();
    await mockWorld(page, state);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/v1/plan-revisions*", async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(`/tasks/${taskId}`);
    await expect(page.getByText("Let's make onboarding")).toBeVisible();
    await expect(
      page.locator('[data-ui-region="sections-loading"]:visible').first(),
    )
      .toBeVisible();
    await expect(plan(page)).toHaveCount(0);
    await still(page, "task-plan-loading");
    release();
    await expect(plan(page)).toHaveCount(1);
    await expect(
      page.locator('[data-ui-region="sections-loading"]:visible').first(),
    )
      .toHaveCount(0);
  });

  test("error with retry", async ({ page }) => {
    const state = world({ messagesStatus: 500 });
    await open(page, state);
    await expect(page.getByText("The conversation could not be loaded."))
      .toBeVisible();
    state.messagesStatus = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Let's make onboarding")).toBeVisible();
  });

  test("forbidden", async ({ page }) => {
    await open(page, world({ messagesStatus: 403 }));
    await expect(page.getByText("You do not have access to this conversation."))
      .toBeVisible();
  });

  test("plan, approval and question read failures show a notice with retry", async ({ page }) => {
    await page.clock.install();
    const state = world({ sectionsStatus: 500 });
    await open(page, state);
    await showPlan(page);
    await expect(
      page.getByText("could not be loaded. What is shown may be out"),
    )
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    // Pause timers so a 3 s section poll cannot recover and unmount the notice before the click.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 250);
    state.sectionsStatus = 200;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.clock.resume();
    await expect(plan(page)).toContainText("Plan, version 3");
    await expect(
      page.getByText("could not be loaded. What is shown may be out"),
    )
      .toHaveCount(0);
  });

  test("plan, approval and question forbidden shows a forbidden notice", async ({ page }) => {
    await open(page, world({ sectionsStatus: 403 }));
    await showPlan(page);
    await expect(
      page.getByText("You do not have access to the plan, approvals"),
    )
      .toBeVisible();
  });

  test("stale keeps the last transcript and offers refresh", async ({ page }) => {
    const state = await open(page);
    await expect(page.getByText("Let's make onboarding")).toBeVisible();
    state.messagesStatus = 500;
    await (await planningSwitch(page)).focus();
    await page.keyboard.press("Escape");
    await page.evaluate(() => globalThis.dispatchEvent(new Event("focus")));
    await expect(page.getByText("This conversation changed elsewhere"))
      .toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Let's make onboarding")).toBeVisible();
    state.messagesStatus = 200;
    await page.getByRole("button", { name: "Refresh conversation" }).click();
    await expect(page.getByText("This conversation changed elsewhere"))
      .toHaveCount(0);
  });

  test("offline disables sending and decisions, then reconnects", async ({ page, context }) => {
    await open(page);
    await page.getByRole("textbox", { name: "Message this task" }).fill("x");
    await context.setOffline(true);
    await page.evaluate(() => globalThis.dispatchEvent(new Event("offline")));
    await expect(page.getByText(/^You are offline\. Your draft/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true }))
      .toBeDisabled();
    await showPlan(page);
    await expect(approve(page, 3)).toBeDisabled();
    await hidePlan(page);
    await context.setOffline(false);
    await page.evaluate(() => globalThis.dispatchEvent(new Event("online")));
    await expect(page.getByText(/^You are offline\. Your draft/)).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Send", exact: true }))
      .toBeEnabled();
  });

  test("conflict on a decision shows the conflict state", async ({ page }) => {
    const state = world();
    state.decideReply = (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: problem(409, "STATE_CONFLICT"),
      });
    await open(page, state);
    await showPlan(page);
    // Wait on state, not time: the plan is loaded when Approve is enabled, the
    // server answered when the mock has seen the decision, and only then is the
    // notice expected. A loaded host slows each step but cannot reorder them.
    await expect(approve(page, 3)).toBeEnabled({ timeout: 15_000 });
    await approve(page, 3).click();
    await expect.poll(() => state.decisions.length, { timeout: 15_000 })
      .toBe(1);
    await expect(page.getByText("Nothing was decided")).toBeVisible({
      timeout: 15_000,
    });
  });

  test("long copy wraps without horizontal scroll", async ({ page }) => {
    const long = "Unbroken".repeat(40) + " " +
      "Long sentence of text. ".repeat(30);
    const state = world();
    state.messages.push(message(9, "assistant", long));
    state.questions = [question({ prompt: long })];
    state.revisions = [{
      ...revision(3),
      body: {
        title: long.slice(0, 200),
        steps: [{ id: "a", title: long.slice(0, 250), detail: long }],
        repositoryId,
      },
    }];
    await open(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
  });
});

for (const locale of ["en-XA", "ar-XB"]) {
  test(`conversation reflows at 320px in ${locale}`, async ({ page }) => {
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "languages", {
        configurable: true,
        value: [value],
      });
    }, locale);
    await mockUserPreferences(page, {
      effectiveLocale: locale,
      direction: locale === "ar-XB" ? "rtl" : "ltr",
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await mockWorld(page, world());
    await page.goto(`/tasks/${taskId}`);
    await expect(page.locator("html")).toHaveAttribute(
      "dir",
      locale === "ar-XB" ? "rtl" : "ltr",
    );
    await expect(page.locator('[data-ui-region="task-conversation"]'))
      .toBeVisible();
    await showPlan(page);
    await expect(page.locator('[data-ui-region="plan-revision"]'))
      .toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
  });
}

test("keyboard reaches the plan decisions and the composer in order", async ({ page }) => {
  await open(page);
  await showPlan(page);
  await approve(page, 3).focus();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Request changes", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Reject", exact: true }))
    .toBeFocused();
  // Space activates the focused control.
  await page.getByRole("button", { name: "Request changes", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "What should change?" }))
    .toBeVisible();
  await hidePlan(page);
  await page.getByRole("textbox", { name: "Message this task" }).focus();
  await page.keyboard.type("hello");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("hello").last()).toBeVisible();
});

test(
  "conversation controls are at least 44px with a coarse pointer",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile",
      "44px applies to coarse pointers; the fine-pointer lane keeps token sizes",
    );
    await open(page);
    const check = async (targets: Locator[]) => {
      for (const control of targets) {
        await control.scrollIntoViewIfNeeded();
        const box = await control.boundingBox();
        const name = await control.evaluate((element) =>
          element.outerHTML.slice(0, 90)
        );
        expect(box!.height, name).toBeGreaterThanOrEqual(44);
        expect(box!.width, name).toBeGreaterThanOrEqual(44);
      }
    };
    await check([
      page.getByRole("button", { name: "Send", exact: true }),
      page.getByRole("textbox", { name: "Message this task" }),
    ]);
    await showPlan(page);
    await check([
      approve(page, 3),
      page.getByRole("button", { name: "Request changes", exact: true }),
      page.getByRole("button", { name: "Reject", exact: true }),
      page.getByRole("button", { name: "Send answer" }),
    ]);
    const planning = await planningSwitch(page);
    await check([planning]);
    const before = await planning.isChecked();
    const planningBox = await planning.boundingBox();
    await planning.click({
      position: { x: planningBox!.width - 4, y: planningBox!.height / 2 },
    });
    await expect(planning).toBeChecked({ checked: !before });
  },
);

for (const scheme of ["light", "dark"] as const) {
  test(`the planning-only item shows its check mark in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    const toggle = await planningSwitch(page);
    const mark = toggle.locator(
      '[data-slot="dropdown-menu-checkbox-item-indicator"] svg',
    );
    await expect(mark).toHaveCount(0);
    const directory = process.env.BAKERY_FS26_SHOTS;
    const area = page.locator('[data-ui-region="planning-only"]');
    if (directory) {
      await area.screenshot({ path: `${directory}/switch-${scheme}-off.png` });
    }
    await toggle.check({ force: true });
    await expect(mark).toBeVisible();
    if (directory) {
      await area.screenshot({ path: `${directory}/switch-${scheme}-on.png` });
    }
  });
}

test("reduced motion and dark scheme stay accessible", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await open(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

const themeKey = "bakery.theme.v1";

async function surfaces(page: Page) {
  return await page.evaluate(() => {
    const root = document.documentElement;
    const read = (selector: string) => {
      const element = document.querySelector(selector) ?? document.body;
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        color: style.color,
        border: style.borderTopColor,
      };
    };
    const luminance = (color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    const shell = read("body");
    const transcript = read('[data-ui-region="task-conversation"]');
    const composer = read('[data-ui-region="composer"] textarea');
    return {
      theme: root.dataset.theme,
      scheme: getComputedStyle(root).colorScheme,
      canvas: getComputedStyle(root).getPropertyValue("--color-canvas").trim()
        .toLowerCase(),
      border: getComputedStyle(root).getPropertyValue("--color-border").trim()
        .toLowerCase(),
      shell,
      transcript,
      composer,
      textLuminance: luminance(transcript.color),
      shellLuminance: luminance(shell.background),
    };
  });
}

test("System theme follows the emulated scheme and re-themes without reload", async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem(key, "system");
  }, themeKey);
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const dark = await surfaces(page);
  expect(dark.scheme).toBe("dark");
  expect(dark.canvas).toBe("#08090a");
  expect(dark.border).toBe("#ffffff14");
  expect(dark.shellLuminance).toBeLessThan(0.2);
  expect(dark.textLuminance).toBeGreaterThan(0.5);

  await page.evaluate(() => {
    (window as unknown as { __noReload: boolean }).__noReload = true;
  });
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const light = await surfaces(page);
  expect(light.scheme).toBe("light");
  expect(light.canvas).toBe("#eeeef0");
  expect(light.border).toBe("#00000014");
  expect(light.shellLuminance).toBeGreaterThan(0.8);
  expect(light.textLuminance).toBeLessThan(0.5);
  expect(light.shell.background).not.toBe(dark.shell.background);
  expect(light.transcript.color).not.toBe(dark.transcript.color);
  expect(light.composer.color).not.toBe(dark.composer.color);
  expect(light.composer.border).not.toBe(dark.composer.border);
  // The same document survived the switch: no reload happened.
  expect(
    await page.evaluate(() =>
      (window as unknown as { __noReload?: boolean }).__noReload
    ),
  ).toBe(true);
  await expect(conversation(page)).toBeVisible();
});

type Stop = { name: string; radio: boolean };

/** Tab through the page once and return every focus stop with its name. */
async function tabStops(page: Page): Promise<Stop[]> {
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur()
  );
  const stops: Stop[] = [];
  for (let step = 0; step < 60; step++) {
    await page.keyboard.press("Tab");
    stops.push(
      await page.evaluate(() => {
        const element = document.activeElement as
          | (HTMLElement & { labels?: NodeListOf<HTMLLabelElement> })
          | null;
        if (!element || element === document.body) {
          return { name: "", radio: false };
        }
        const name = element.getAttribute("aria-label") ??
          element.labels?.[0]?.textContent ?? element.textContent ?? "";
        return {
          name: name.trim(),
          radio: element.getAttribute("type") === "radio" ||
            element.getAttribute("role") === "radio",
        };
      }),
    );
  }
  return stops;
}

/**
 * The plan's own focus sequence: from the first question option through
 * Reject. Anything between that exists only in one layout (sheet chrome) is
 * dropped by name.
 */
async function planTabOrder(page: Page): Promise<string[]> {
  const stops = await tabStops(page);
  // The sheet traps focus, so its stops cycle; unique stops in first-seen
  // order, rotated to start at the first question option, give one lap.
  const unique: Stop[] = [];
  for (const stop of stops) {
    if (!unique.some((seen) => seen.name === stop.name)) unique.push(stop);
  }
  const first = unique.findIndex((stop) =>
    stop.radio && stop.name === "Bakery only"
  );
  expect(first, JSON.stringify(stops)).toBeGreaterThanOrEqual(0);
  const lap = [...unique.slice(first), ...unique.slice(0, first)];
  const last = lap.findIndex((stop) => stop.name === "Reject");
  expect(last, JSON.stringify(stops)).toBeGreaterThan(0);
  const sheetOnly = ["Close plan", "Planning only"];
  return lap.slice(0, last + 1).map((stop) => stop.name).filter((name) =>
    !sheetOnly.includes(name)
  );
}

test(
  "200% zoom keeps the conversation reachable, unclipped and in focus order",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "200% of a phone is narrower than the 320px reflow floor, which the en-XA/ar-XB cases cover",
    );
    await page.addInitScript((key) => {
      localStorage.setItem(key, "system");
    }, themeKey);
    await page.emulateMedia({ colorScheme: "dark" });
    await open(page);
    await showPlan(page);
    await page.getByLabel("Bakery only").check({ force: true });
    const baseline = await planTabOrder(page);
    const lightAxe = await (async () => {
      await page.emulateMedia({ colorScheme: "light" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      return (await new AxeBuilder({ page }).analyze()).violations.map((v) =>
        v.id
      );
    })();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // 1280x800 at 100% is a 640x400 CSS-pixel viewport at 200% zoom.
    await page.setViewportSize({ width: 640, height: 400 });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(conversation(page)).toBeVisible();
    await showPlan(page);
    await expect(plan(page)).toBeVisible();
    await expect(approve(page, 3)).toBeEnabled();
    const send = page.getByRole("button", { name: "Send answer" });
    await expect(send).toBeDisabled();
    // Operate the question: choosing an option enables Send answer.
    await page.getByLabel("Bakery only").check({ force: true });
    await expect(send).toBeEnabled();
    const controls = [
      approve(page, 3),
      page.getByRole("button", { name: "Request changes", exact: true }),
      page.getByRole("button", { name: "Reject", exact: true }),
      send,
      page.getByRole("radio", { name: "Bakery only" }),
    ];
    for (const control of controls) {
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeVisible();
      await expect(control).toBeInViewport({ ratio: 1 });
      const box = await control.boundingBox();
      const viewport = page.viewportSize()!;
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
      // No ancestor clips or covers the control: the hit target is the control.
      expect(
        await control.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          );
          return !!hit &&
            (element.contains(hit) || hit.contains(element) ||
              !!element.closest("label")?.contains(hit));
        }),
      ).toBe(true);
    }
    expect(
      await page.evaluate(() =>
        document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      ),
    ).toBe(true);
    const zoomed = await planTabOrder(page);
    expect(zoomed).toEqual(baseline);
    expect(zoomed.slice(-3)).toEqual([
      "Approve plan, version 3",
      "Request changes",
      "Reject",
    ]);
    expect(zoomed.length).toBeGreaterThanOrEqual(5);
    await controls[0].scrollIntoViewIfNeeded();
    await windowStill(page, "plan-zoom-200-decisions");
    // Axe at 200% zoom in System dark finds nothing the 100% light case lacks.
    const zoomAxe = (await new AxeBuilder({ page }).analyze()).violations
      .map((v) => v.id);
    expect(zoomAxe.filter((id) => !lightAxe.includes(id))).toEqual([]);
    // Operable: the approval decision opens its form.
    await page.getByRole("button", { name: "Request changes", exact: true })
      .click();
    await expect(page.getByRole("textbox", { name: "What should change?" }))
      .toBeVisible();
    // The composer stays reachable at 200%: dismiss the sheet, then type.
    await hidePlan(page);
    const composer = page.getByRole("textbox", { name: "Message this task" });
    await composer.scrollIntoViewIfNeeded();
    await expect(composer).toBeInViewport({ ratio: 1 });
    await composer.fill("zoom check");
    await expect(composer).toHaveValue("zoom check");
    await composer.fill("");
    await expect(composer).toHaveValue("");
  },
);

test("Plan first creates the task with a human-approved plan stage and starts no run", async ({ page }) => {
  const state = world();
  await mockWorld(page, state);
  const created: { key: string | undefined; body: Record<string, unknown> }[] =
    [];
  let runCalls = 0;
  await page.route("**/v1/repositories?*", (route) =>
    route.fulfill({
      json: {
        items: [{
          id: repositoryId,
          applicationId,
          slug: "web",
          integrationConnectionId: "00000000-0000-4000-8000-000000000007",
          providerRepoId: "1",
          owner: "example",
          name: "web",
          defaultBranch: "main",
          activeProfileId: profileId,
          archivedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        }],
        nextCursor: null,
      },
    }));
  await page.route(
    "**/v1/tasks?*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route("**/v1/tasks", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    return route.fulfill({ status: 201, json: state.task });
  });
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    runCalls += 1;
    return route.fulfill({ status: 500, json: problem(500, "INTERNAL") });
  });
  await page.goto("/tasks/new");
  await page.getByRole("combobox", { name: /^Repository/ }).selectOption(
    repositoryId,
  );
  await page.getByRole("textbox", { name: "What should the agent do?" }).fill(
    "Plan this\n\nDescribe it",
  );
  await page.getByText("More options").click();
  await page.getByRole("switch", { name: "Ask for a plan first" }).check();
  await expect(page.getByRole("combobox", { name: /^Workflow/ }))
    .toBeVisible();
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  expect(created).toHaveLength(1);
  expect(created[0].body).toMatchObject({
    title: "Plan this",
    approvalPolicy: { plan: "human_approval" },
  });
  expect(created[0].body.approvalPolicy).not.toHaveProperty("presetId");
  expect(runCalls).toBe(0);
  await expect(conversation(page)).toBeVisible();
});

type Subscribe = {
  connection: number;
  scopes: { type: string; id: string }[];
};

/** A scripted /v1/events server: hello, then a cursor for every subscribe. */
type Stream = {
  connections: WebSocketRoute[];
  subscribes: Subscribe[];
  push: () => void;
  drop: () => void;
};

const scopesByConnection = (stream: Stream) => {
  const byConnection = new Map<number, string[]>();
  for (const subscribe of stream.subscribes) {
    const scopes = byConnection.get(subscribe.connection) ?? [];
    for (const scope of subscribe.scopes) {
      const named = `${scope.type}:${scope.id}`;
      expect(scopes).not.toContain(named);
      scopes.push(named);
    }
    byConnection.set(subscribe.connection, scopes);
  }
  return [...byConnection.values()].map((scopes) => scopes.sort());
};

const shellAndConversationScopes = () =>
  [
    `conversation:${conversationId}`,
    `inbox:${principalId}`,
    `task:${taskId}`,
  ].sort();
async function mockStream(page: Page, openAfterMs = 0): Promise<Stream> {
  const connections: WebSocketRoute[] = [];
  const requests = new Map<WebSocketRoute, string>();
  const stream: Stream = {
    connections,
    subscribes: [],
    push: () => {},
    drop: () => {},
  };
  let sequence = 1;
  const cursor = (socket: WebSocketRoute) => {
    sequence += 1;
    socket.send(JSON.stringify({
      type: "cursor",
      requestId: requests.get(socket),
      cursor: `cursor-${sequence}`,
      highwater: String(sequence),
    }));
  };
  await page.routeWebSocket(/\/v1\/events/, async (socket) => {
    await new Promise((done) => setTimeout(done, openAfterMs));
    connections.push(socket);
    socket.send(JSON.stringify({
      type: "hello",
      protocolVersion: 1,
      connectionId: crypto.randomUUID(),
      highwater: "1",
      retainedFrom: "0",
    }));
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message)) as Record<string, unknown>;
      if (frame.type !== "subscribe") return;
      stream.subscribes.push({
        connection: connections.length,
        scopes: frame.scopes as { type: string; id: string }[],
      });
      requests.set(socket, String(frame.requestId));
      cursor(socket);
    });
  });
  const changed = (socket: WebSocketRoute) => {
    socket.send(JSON.stringify({
      type: "events",
      requestId: requests.get(socket),
      events: [],
      highwater: String(sequence + 1),
    }));
    cursor(socket);
  };
  stream.push = () => {
    const socket = connections.at(-1);
    if (socket) changed(socket);
  };
  stream.drop = () => connections.at(-1)?.close();
  return stream;
}

test.describe("participants and live updates", () => {
  test("names every author from the participant projection and lists them", async ({ page }) => {
    const state = world({ participants: [teammate, me] });
    await open(page, state);
    await showPlan(page);
    const transcript = page.getByRole("log", {
      name: "Conversation transcript",
    });
    await expect(transcript.getByText("Dana Teammate")).toBeVisible();
    await expect(transcript.getByText("A teammate", { exact: true }))
      .toHaveCount(
        0,
      );
    await expect(transcript.locator('[data-variant="person"]').first())
      .toContainText("You");
    await expect(transcript.locator('[data-variant="agent"]')).toContainText(
      "Agent",
    );
    const people = page.locator('[data-ui-region="participants"]');
    await expect(people).toHaveAccessibleName("People in this conversation");
    await expect(people.getByRole("listitem")).toHaveCount(2);
    await expect(people.getByRole("listitem").first()).toContainText(
      "Alex Builder (you)",
    );
    await expect(people.getByRole("img", { name: "Dana Teammate" }))
      .toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

  test("an unnamed teammate is 'A teammate', never part of an id, and the page still works", async ({ page }) => {
    await open(page, world());
    await showPlan(page);
    const people = page.locator('[data-ui-region="participants"]');
    await expect(people.getByText("A teammate")).toBeVisible();
    // The reader, with no name in the projection, is "You": not "You (you)".
    await expect(people.getByText("You", { exact: true })).toBeVisible();
    await expect(people).not.toContainText("00000000");
  });

  test("a second participant's message, decision and answer appear without reload", async ({ page }) => {
    const state = world({ participants: [teammate, me] });
    const stream = await mockStream(page);
    await open(page, state);
    await showPlan(page);
    await expect.poll(() => stream.connections.length).toBe(1);
    await expect.poll(() => scopesByConnection(stream)).toEqual([
      shellAndConversationScopes(),
    ]);
    await expect(approve(page, 3)).toBeVisible();
    state.messages.push(
      message(4, "user", "I looked at it too.", otherPrincipalId),
    );
    state.approvals = [approval(3, {
      status: "answered",
      decision: "approve",
      decidedBy: otherPrincipalId,
    })];
    state.questions = [question({
      status: "answered",
      answer: { optionId: "bakery" },
      answeredBy: otherPrincipalId,
    })];
    state.task = { ...state.task, planningOnly: true, version: 4 };
    stream.push();
    await expect(page.getByRole("log").getByText("I looked at it too."))
      .toBeVisible();
    await expect(page.getByText("Dana Teammate approved plan, version 3"))
      .toBeVisible();
    await expect(approve(page, 3)).toHaveCount(0);
    await expect(page.getByText("Answered by Dana Teammate")).toBeVisible();
    await expect(await planningSwitch(page)).toBeChecked();
  });

  test("scopes learnt while the live socket is still connecting are all subscribed", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const stream = await mockStream(page, 2500);
    await open(page, world({ participants: [teammate, me] }));
    await expect.poll(() => scopesByConnection(stream), { timeout: 10_000 })
      .toEqual([shellAndConversationScopes()]);
    expect(errors).toEqual([]);
  });

  test("a second participant's planning-only change shows live and survives a reconnect", async ({ page }) => {
    const state = world({ participants: [teammate, me] });
    const stream = await mockStream(page);
    await open(page, state);
    await showPlan(page);
    await expect.poll(() => stream.connections.length).toBe(1);
    await expect.poll(() => scopesByConnection(stream)).toEqual([
      shellAndConversationScopes(),
    ]);
    const toggle = await planningSwitch(page);
    await expect(toggle).not.toBeChecked();
    state.task = { ...state.task, planningOnly: true, version: 4 };
    stream.push();
    await expect(toggle).toBeChecked();
    // The stream drops and the teammate turns it off meanwhile: the page says
    // the feed is lost, and the return re-reads the task without a reload.
    stream.drop();
    await expect(page.locator('[data-ui-region="live-lost"]')).toBeVisible();
    state.task = { ...state.task, planningOnly: false, version: 5 };
    await expect.poll(() => stream.connections.length, { timeout: 15_000 })
      .toBe(2);
    await expect.poll(() => scopesByConnection(stream)).toEqual([
      shellAndConversationScopes(),
      shellAndConversationScopes(),
    ]);
    await expect(toggle).not.toBeChecked();
    await expect(page.locator('[data-ui-region="live-lost"]')).toHaveCount(0);
    // Reading never wrote: this participant sent no task update.
    expect(state.patches).toHaveLength(0);
  });

  test("a dropped stream is announced and everything is re-read when it returns", async ({ page }) => {
    const state = world({ participants: [teammate, me] });
    const stream = await mockStream(page);
    await open(page, state);
    await expect.poll(() => stream.connections.length).toBe(1);
    await expect.poll(() => scopesByConnection(stream)).toEqual([
      shellAndConversationScopes(),
    ]);
    stream.drop();
    await expect(page.locator('[data-ui-region="live-lost"]')).toBeVisible();
    state.messages.push(
      message(5, "user", "While you were away.", otherPrincipalId),
    );
    await expect.poll(() => stream.connections.length, { timeout: 15_000 })
      .toBe(2);
    await expect.poll(() => scopesByConnection(stream)).toEqual([
      shellAndConversationScopes(),
      shellAndConversationScopes(),
    ]);
    await expect(page.getByRole("log").getByText("While you were away."))
      .toBeVisible();
    await expect(page.locator('[data-ui-region="live-lost"]')).toHaveCount(0);
  });

  test("a stale answer after a teammate answered shows the conflict and the recorded answer", async ({ page }) => {
    const state = world({ participants: [teammate, me] });
    state.answerReply = (route) => {
      state.questions = [question({
        status: "answered",
        answer: { optionId: "choose" },
        answeredBy: otherPrincipalId,
        version: 3,
      })];
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: problem(409, "STATE_CONFLICT"),
      });
    };
    await open(page, state);
    await showPlan(page);
    await page.getByLabel("Bakery only").check({ force: true });
    await page.getByRole("button", { name: "Send answer" }).click();
    await expect(page.getByText("Someone already answered")).toBeVisible();
    await expect(page.getByText("Answered by Dana Teammate")).toBeVisible();
    await expect(page.getByText("Choose repositories")).toBeVisible();
    await expect(page.locator('[data-slot="question-status"]')).toHaveText(
      "Answered",
    );
    expect(state.answers).toHaveLength(1);
  });

  test("the draft stays private while a teammate writes", async ({ page }) => {
    const state = world({ participants: [teammate, me] });
    const stream = await mockStream(page);
    await open(page, state);
    await expect.poll(() => stream.connections.length).toBe(1);
    await expect.poll(() => scopesByConnection(stream)).toEqual([
      shellAndConversationScopes(),
    ]);
    const box = page.getByRole("textbox", { name: "Message this task" });
    await box.fill("Not yet");
    state.messages.push(message(6, "user", "From Dana.", otherPrincipalId));
    stream.push();
    await expect(page.getByRole("log").getByText("From Dana.")).toBeVisible();
    await expect(box).toHaveValue("Not yet");
    expect(state.sent).toHaveLength(0);
  });
});

test("the trail leads back to Tasks and names the task as the current page", async ({ page, isMobile }) => {
  // The trail is in the top bar; a phone shows the page title there instead.
  test.skip(isMobile, "the top bar shows no trail on a phone");
  await open(page);
  const trail = page.getByRole("navigation", { name: "Breadcrumb" });
  const links = trail.getByRole("link");
  await expect(links).toHaveCount(1);
  await expect(links.first()).toContainText("Tasks");
  await expect(links.first()).toHaveAttribute("href", "/tasks");
  // The task's title, not its raw id, is the current page.
  const current = trail.locator("[aria-current=page]");
  await expect(current).toHaveCount(1);
  await expect(current).toHaveText("Add repository onboarding");
  await page.mouse.move(900, 600);
  await shot(page, "breadcrumbs-task", [], {
    windowOnly: true,
    only: "desktop",
  });
});

// ---- #57 task page: the run leads the notice and the badge, plain failures,
// ---- Details, answer reasons, and the item 10 frame (stills below) ----

const runStepId = "00000000-0000-4000-8000-000000000021";
const patchBody =
  "diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n";
const patchDigest = createHash("sha256").update(patchBody).digest("hex");
const runFixture = (status: string) => ({
  id: runId,
  taskId,
  workflowVersionId: "00000000-0000-4000-8000-000000000022",
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: null,
  workspaceBaseSha: null,
  requestedBy: principalId,
  inngestRunId: null,
  // Required since #921: the run's pinned environment.
  environment: "live",
  status,
  budgetLimitUsd: "10.00",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: ["completed", "failed", "canceled"].includes(status)
    ? "2026-01-01T00:02:00.000Z"
    : null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:02:00.000Z",
  version: 1,
  budgetSummary: {
    installation: null,
    run: {
      scope: "run",
      runId,
      periodStart: null,
      periodEnd: null,
      limitUsd: "10",
      reservedUsd: "0",
      settledUsd: "1",
      availableUsd: "9",
      unknownCount: 0,
    },
  },
});
const stepFixture = {
  id: runStepId,
  runId,
  stepKey: "publish",
  iteration: 1,
  seatMemory: null,
  status: "completed",
  input: {},
  output: null,
  error: null,
  startedAt: "2026-01-01T00:00:02.000Z",
  finishedAt: "2026-01-01T00:02:00.000Z",
  createdAt: "2026-01-01T00:00:02.000Z",
  updatedAt: "2026-01-01T00:02:00.000Z",
  version: 1,
  handoffManifest: null,
};
const patchArtifact = {
  id: "00000000-0000-4000-8000-000000000050",
  taskId,
  artifactType: "patch",
  name: "candidate.patch",
  currentVersionId: "00000000-0000-4000-8000-000000000052",
  createdAt: "2026-01-01T00:01:00.000Z",
  updatedAt: "2026-01-01T00:01:00.000Z",
  version: 1,
};
const notesArtifact = {
  id: "00000000-0000-4000-8000-000000000053",
  taskId,
  artifactType: "plan",
  name: "plan-notes.md",
  currentVersionId: "00000000-0000-4000-8000-000000000055",
  createdAt: "2026-01-01T00:01:10.000Z",
  updatedAt: "2026-01-01T00:01:10.000Z",
  version: 1,
};
const versionFixture = (
  artifact: typeof patchArtifact,
  id: string,
  revision: number,
  mediaType: string,
  sizeBytes: number,
) => ({
  id,
  artifactId: artifact.id,
  revision,
  runStepId,
  authorId: principalId,
  mediaType,
  sizeBytes,
  sha256: patchDigest,
  subjectHeadSha: null,
  subjectBaseSha: null,
  metadata: {},
  createdAt: artifact.createdAt,
  updatedAt: artifact.updatedAt,
  version: 1,
});

/** An active task whose current run has the given status, with two artifacts. */
async function openRun(
  page: Page,
  status: string,
  overrides: Partial<World> = {},
  steps: unknown[] = [stepFixture],
  run: Record<string, unknown> = {},
) {
  const state = world({
    task: {
      ...baseTask,
      status: "active",
      currentRunId: runId,
      approvalPolicy: { plan: "automatic" },
    },
    revisions: [],
    approvals: [],
    questions: [],
    ...overrides,
  });
  await mockWorld(page, state);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: { ...runFixture(status), ...run } }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: page_(steps) }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: page_([patchArtifact, notesArtifact]) }),
  );
  await page.route(
    "**/v1/pull-requests?*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route(
    `**/v1/artifacts/${patchArtifact.id}/versions*`,
    (route) =>
      route.fulfill({
        json: page_([
          versionFixture(
            patchArtifact,
            patchArtifact.currentVersionId,
            2,
            "text/x-diff",
            Buffer.byteLength(patchBody),
          ),
          versionFixture(
            patchArtifact,
            "00000000-0000-4000-8000-000000000060",
            1,
            "text/x-diff",
            Buffer.byteLength(patchBody),
          ),
        ]),
      }),
  );
  await page.route(
    `**/v1/artifacts/${notesArtifact.id}/versions*`,
    (route) =>
      route.fulfill({
        json: page_([
          versionFixture(
            notesArtifact,
            notesArtifact.currentVersionId,
            1,
            "text/markdown",
            40,
          ),
        ]),
      }),
  );
  await page.route(
    "**/v1/artifact-versions/*/content*",
    (route) =>
      route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/x-diff",
          "content-length": String(Buffer.byteLength(patchBody)),
          etag: `"${patchDigest}"`,
        },
        body: patchBody,
      }),
  );
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  return state;
}

for (
  const [status, notice] of [
    [
      "running",
      "A run is in progress. Your message is saved and the agent reads it at its next step.",
    ],
    [
      "paused",
      "This run is paused. Your message is saved and the agent reads it when the run is resumed.",
    ],
    [
      "blocked",
      "This run is blocked. Your message is saved and the agent reads it when the run continues.",
    ],
    ["failed", null],
    ["completed", null],
  ] as const
) {
  test(`the message notice follows the run: ${status}`, async ({ page, isMobile }) => {
    await openRun(page, status);
    const composer = page.locator('[data-ui-region="composer"]');
    await expect(composer.getByRole("textbox")).toBeVisible();
    if (notice === null) {
      await expect(composer.getByText("A run is in progress.")).toHaveCount(0);
      await expect(composer.getByText(/^This run is blocked\./)).toHaveCount(0);
      await expect(composer.getByText(/^This run is paused\./)).toHaveCount(0);
    } else {
      const shown = isMobile && status === "running"
        ? "Run in progress. The agent reads this at its next step."
        : notice;
      await expect(composer.getByText(shown, { exact: true })).toBeVisible();
      // A paused run does not say a run is in progress: nothing runs until it resumes.
      if (status === "paused") {
        await expect(composer.getByText("A run is in progress.")).toHaveCount(
          0,
        );
      }
    }
  });
}

test("a blocked run has one status, the reason, and no 'no steps' text", async ({ page }) => {
  await openRun(page, "blocked", {}, []);
  const section = page.locator("body");
  await expect(
    section.getByText("This run is waiting for another task to finish.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(section.getByText("No steps have been recorded.")).toHaveCount(
    0,
  );
  await expect(section.getByText("Blocked", { exact: true }).first())
    .toBeVisible();
  if ((page.viewportSize()?.width ?? 1280) >= 744) {
    // The page's own status badge reads the same.
    await expect(page.getByText("Implementing", { exact: true })).toHaveCount(
      0,
    );
  }
});

test("Stop task in the task menu cancels the run after a confirm", async ({ page }) => {
  await openRun(page, "running");
  const sent: unknown[] = [];
  await page.route(`**/v1/runs/${runId}/controls`, (route) => {
    if (route.request().method() !== "POST") {
      return route.fallback();
    }
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: runFixture("running") });
  });
  const menu = page.getByRole("button", { name: "More task actions" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Stop task" }).click();
  const confirm = page.getByRole("dialog", { name: "Cancel this run?" });
  await confirm.getByRole("button", { name: "Keep running" }).click();
  await expect(confirm).toHaveCount(0);
  expect(sent).toEqual([]);

  await menu.click();
  await page.getByRole("menuitem", { name: "Stop task" }).click();
  await confirm.getByRole("button", { name: "Cancel run" }).click();
  await expect(confirm).toHaveCount(0);
  expect(sent).toEqual([{ action: "cancel" }]);
});

test("the status says Queued while the run waits for a machine", async ({ page }) => {
  await openRun(page, "queued", {}, [], { stage: "plan" });
  const pill = page.locator('[data-ui-region="task-status"]');
  await expect(pill).toHaveText("Plan · Queued");
  await expect(pill).toHaveAttribute("data-status", "queued");
});

test("the status stays on Plan while a run has not started building (#429)", async ({ page }) => {
  await openRun(page, "running", {}, [stepFixture], { stage: "plan" });
  await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
    "Plan · Working",
  );
});

for (
  const { title, status, questions, run, line, warns } of [
    {
      title: "an open sign-off reads waiting for approval",
      status: "waiting_input",
      questions: [question({ kind: "approval", runId })],
      run: { stage: "plan", planSignoff: "needed" },
      line: "Plan · Waiting for approval",
      warns: true,
    },
    {
      title: "an open question reads waiting for an answer",
      status: "waiting_input",
      questions: [question({ runId })],
      run: { stage: "plan", planSignoff: "needed" },
      line: "Plan · Waiting for an answer",
      warns: true,
    },
    {
      title: "a lapsed sign-off reads working, with no warning",
      status: "running",
      questions: [
        question({ kind: "approval", runId, expiresAt: stamp(1) }),
      ],
      run: { stage: "plan", planSignoff: "needed" },
      line: "Plan · Working",
      warns: false,
    },
    {
      title: "a sign-off still ahead reads working",
      status: "running",
      questions: [],
      run: { stage: "plan", planSignoff: "needed" },
      line: "Plan · Working",
      warns: false,
    },
    {
      title: "a given sign-off reads implement once the build runs",
      status: "running",
      questions: [],
      run: { stage: "implement", planSignoff: "approved" },
      line: "Implement · Working",
      warns: false,
    },
    {
      title: "a run with no sign-off reads working",
      status: "running",
      questions: [],
      run: { stage: "plan" },
      line: "Plan · Working",
      warns: false,
    },
  ] as const
) {
  test(`the status line: ${title} (#429)`, async ({ page }) => {
    await openRun(
      page,
      status,
      {
        task: {
          ...baseTask,
          status: status === "running" ? "active" : status,
          currentRunId: runId,
          approvalPolicy: { plan: "automatic" },
        },
        questions: [...questions],
      },
      [stepFixture],
      run,
    );
    const pill = page.locator('[data-ui-region="task-status"]');
    await expect(pill).toHaveText(line);
    await expect(pill).toHaveAttribute(
      "data-status",
      warns ? "needsYou" : "working",
    );
  });
}

test("Current run has one status badge, and the run id sits under Details", async ({ page }) => {
  await openRun(page, "running");
  const heading = page.getByRole("heading", { name: "Current run" });
  await expect(heading).toBeVisible();
  await expect(runState(page)).toHaveText("Running");
  await expect(page.getByText("Running", { exact: true })).toHaveCount(1);
  const row = page.getByTestId("run-id-row");
  await expect(row).toBeHidden();
  await openRunTool(page);
  await expect(row).toBeVisible();
  await expect(row).toContainText("Run ID");
  await expect(row).toContainText(runId.slice(0, 8));
  await expect(row).not.toContainText(runId.slice(0, 9));
});

test("a part of the page that did not load is a warning notice with an outline Try again", async ({ page }) => {
  await open(page, world({ messagesStatus: 500, sectionsStatus: 500 }));
  await expect(page.getByText("The conversation could not be loaded."))
    .toBeVisible();
  const retries = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retries.first()).toBeVisible();
  for (const retry of await retries.all()) {
    await expect(retry).toHaveAttribute("data-variant", "outline");
  }
});

test("the Planning only hint is visible under the switch", async ({ page }) => {
  await open(page);
  await planningSwitch(page);
  await expect(
    page.getByText("Turn on to stop after the plan, so no run starts."),
  ).toBeVisible();
});

test("the Planning only hint says no run starts once the switch is on", async ({ page }) => {
  await open(page, world({ task: { ...baseTask, planningOnly: true } }));
  await expect(await planningSwitch(page)).toHaveAccessibleDescription(
    "This task stops after the plan. No run starts from it.",
  );
});

for (
  const [planningOnly, hint] of [
    [false, "Turn on so no new run starts after the current one."],
    [true, "The current run finishes. No new run starts after it."],
  ] as const
) {
  test(`with a run current and Planning only ${planningOnly ? "on" : "off"} the hint speaks of that run`, async ({ page }) => {
    await openRun(page, "running", {
      task: {
        ...baseTask,
        status: "active",
        currentRunId: runId,
        planningOnly,
      },
    });
    await expect(await planningSwitch(page)).toHaveAccessibleDescription(hint);
  });
}

test("the Planning only switch never points at a description that is not there", async ({ page }) => {
  await open(page);
  const toggle = await planningSwitch(page);
  const id = await toggle.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
  await expect(toggle).toHaveAccessibleDescription(
    "Turn on to stop after the plan, so no run starts.",
  );
});

test("the Planning only switch sits in the task menu, outside the plan", async ({ page }) => {
  await open(page);
  await showPlan(page);
  await expect(planCard(page).getByRole("switch", { name: "Planning only" }))
    .toHaveCount(0);
  await expect(
    planCard(page).getByRole("menuitemcheckbox", { name: "Planning only" }),
  ).toHaveCount(0);
  await planningSwitch(page);
  await expect(
    page.getByRole("menu").getByRole("menuitemcheckbox", {
      name: "Planning only",
    }),
  ).toBeVisible();
});

// ---- stills for the #57 review (BAKERY_STILLS_DIR; nothing is written otherwise)

test("still: the task page with a failed run and two artifacts", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await openRun(page, "failed");
  await expect(page.getByText("candidate.patch").first()).toBeVisible();
  await still(page, "task-page-failed");
});

/** Scroll every scroller to its end; what is left over is the page scrolling as a whole. */
async function scrollEverythingToItsEnd(page: Page) {
  return await page.evaluate(() => {
    for (const node of Array.from(document.querySelectorAll("*"))) {
      if (!(node instanceof HTMLElement)) continue;
      if (
        /(auto|scroll)/.test(getComputedStyle(node).overflowY) &&
        node.scrollHeight > node.clientHeight + 1
      ) node.scrollTop = node.scrollHeight;
    }
    const root = document.scrollingElement as HTMLElement;
    const composer = document.querySelector('[data-ui-region="composer"]');
    return {
      overflow: root.scrollHeight - root.clientHeight,
      scrollTop: root.scrollTop,
      composerBottom: composer?.getBoundingClientRect().bottom ?? 0,
      windowHeight: globalThis.innerHeight,
    };
  });
}

for (
  const [label, width, height] of [["1440", 1440, 900], [
    "390",
    390,
    844,
  ]] as const
) {
  for (const status of ["running", "blocked", "failed", "completed"] as const) {
    test(`the task page is the window: it never scrolls as a whole (${label}, ${status})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openRun(page, status);
      await expect(page.getByRole("textbox", { name: "Message this task" }))
        .toBeVisible();
      await settle(page);
      const result = await scrollEverythingToItsEnd(page);
      // The frame is exactly the window: the document has nothing to scroll,
      // and the message area ends inside it.
      expect(result.overflow).toBeLessThanOrEqual(0);
      expect(result.scrollTop).toBe(0);
      expect(result.composerBottom).toBeLessThanOrEqual(
        result.windowHeight + 1,
      );
    });
  }
}

test("still: the task page at the window top and the very bottom", async ({ page }) => {
  const directory = process.env.BAKERY_STILLS_DIR;
  test.skip(!directory, "BAKERY_STILLS_DIR is not set");
  test.setTimeout(laneBudgetMs(120_000));
  await openRun(page, "failed");
  await expect(page.getByText("candidate.patch").first()).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (
      const [label, width, height] of [["1440", 1440, 900], [
        "390",
        390,
        844,
      ]] as const
    ) {
      await page.setViewportSize({ width, height });
      await page.goto(`/tasks/${taskId}`);
      await expect(page.getByRole("textbox", { name: "Message this task" }))
        .toBeVisible();
      await settle(page);
      await scrollEverythingToItsEnd(page);
      await page.screenshot({
        path: `${directory}/task-page-window-${label}-${scheme}-bottom.png`,
      });
      await page.evaluate(() => {
        for (const node of Array.from(document.querySelectorAll("*"))) {
          if (node instanceof HTMLElement && node.scrollTop > 0) {
            node.scrollTop = 0;
          }
        }
      });
      await page.screenshot({
        path: `${directory}/task-page-window-${label}-${scheme}-top.png`,
      });
    }
  }
});

async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all([
      document.fonts.ready,
      ...document.getAnimations()
        .filter((animation) =>
          animation.effect?.getComputedTiming().endTime !== Infinity
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ])
  );
}

async function shootWindow(page: Page, name: string, device: string) {
  const directory = process.env.BAKERY_STILLS_DIR ?? "";
  await page.mouse.move(5, 5);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect.poll(() =>
      page.evaluate(
        (name) => matchMedia(`(prefers-color-scheme: ${name})`).matches,
        scheme,
      )
    ).toBe(true);
    await settle(page);
    await page.screenshot({
      path: `${directory}/${name}-${device}-${scheme}.png`,
    });
  }
}

async function quietRun(page: Page) {
  await page.route("**/v1/tasks?*", (route) =>
    route.fulfill({
      json: page_([
        { ...baseTask, status: "active", currentRunId: runId },
        ...[
          ["91", "Fix the flaky checkout test", "completed"],
          ["92", "Write the release notes for 1.0", "waiting_input"],
          ["93", "Upgrade the worker image", "failed"],
        ].map(([suffix, title, status]) => ({
          ...baseTask,
          id: `00000000-0000-4000-8000-0000000009${suffix}`,
          title,
          status,
          currentRunId: null,
        })),
      ]),
    }));
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("running")]) }),
  );
  await page.route(
    `**/v1/runs/${runId}/requests/mine`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  for (
    const empty of [
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      `**/v1/runs/${runId}/checks*`,
      `**/v1/runs/${runId}/reviews*`,
      `**/v1/runs/${runId}/delivery-decisions*`,
      `**/v1/runs/${runId}/route-continuations`,
    ]
  ) await page.route(empty, (route) => route.fulfill({ json: page_([]) }));
}

async function seedRunOutput(page: Page) {
  await page.route("**/v1/output-streams?*", (route) =>
    route.fulfill({
      json: {
        items: [stepStream(stepFixture.id)],
        nextCursor: null,
        encodedBytes: 32,
      },
    }));
  await page.route(
    `**/v1/jobs/${contentUuid(81)}/attempts?*`,
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.routeWebSocket("**/v1/events?*", (socket) => {
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.type !== "output.subscribe") return;
      const sent = stepOutputBatch(frame.requestId);
      socket.send(JSON.stringify({
        ...sent,
        batch: {
          ...sent.batch,
          parts: [{
            ...sent.batch.parts[0],
            text:
              "Pushed rig/onboarding to origin\nOpened the pull request\nWaiting for the checks to start\n",
          }],
        },
      }));
    });
  });
}

const sideChatId = "00000000-0000-4000-8000-0000000009c1";

async function seedSideChat(page: Page) {
  await page.route(
    "**/v1/conversations",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
          status: 201,
          json: {
            id: sideChatId,
            applicationId: null,
            repositoryId: null,
            title: baseTask.title,
            createdBy: principalId,
            archivedAt: null,
            createdAt: baseTask.createdAt,
            updatedAt: baseTask.createdAt,
            version: 1,
          },
        })
        : route.fallback(),
  );
  for (const read of ["messages", "turns"]) {
    await page.route(
      `**/v1/conversations/${sideChatId}/${read}*`,
      (route) => route.fulfill({ json: page_([]) }),
    );
  }
  await page.route(
    "**/v1/agent-defaults/options*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route("**/v1/agent-defaults", (route) =>
    route.fulfill({
      json: {
        writer: null,
        reviewer: null,
        answering: null,
        answerer: {
          agentId: "00000000-0000-4000-8000-000000000401",
          name: "Drafting agent",
          state: "ready",
          model: "gpt-6.2-sol",
          answersChat: true,
        },
        version: 1,
      },
    }));
}

test(
  "still: the task page while its run works, with tools and the menu",
  async ({ page }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const phone = testInfo.project.name === "mobile";
    const device = phone ? "phone" : "desktop";
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await openRun(page, "running", { revisions: world().revisions });
    await quietRun(page);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message this task" }))
      .toBeVisible();
    await settle(page);
    await shootWindow(page, "rework-running", device);
    await page.getByRole("button", {
      name: phone ? "Tools" : "Changes",
      exact: true,
    }).click();
    await expect(page.locator('[data-ui-region="tool-panel"]')).toBeVisible();
    if (phone) await page.getByRole("tab", { name: "Changes" }).click();
    await settle(page);
    await shootWindow(page, "rework-tools", device);
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-ui-region="tool-panel"]')).toHaveCount(0);
    await page.getByRole("button", { name: "More task actions" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await shootWindow(page, "rework-menu", device);
  },
);

test(
  "still: a new task before anything is said",
  async ({ page }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const phone = testInfo.project.name === "mobile";
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await open(
      page,
      world({ messages: [], revisions: [], approvals: [], questions: [] }),
    );
    await expect(page.getByRole("textbox", { name: "Message this task" }))
      .toBeVisible();
    await settle(page);
    await shootWindow(page, "rework-empty", phone ? "phone" : "desktop");
  },
);

test(
  "recording: a message, the plan and the changes without leaving the task",
  async ({ browser }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const size = { width: 1440, height: 900 };
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      storageState: testInfo.project.use.storageState,
      viewport: size,
      recordVideo: { dir: `${process.env.BAKERY_STILLS_DIR}/recording`, size },
    });
    const page = await context.newPage();
    await mockAuthenticatedSession(page);
    await openRun(page, "running", { revisions: world().revisions });
    await quietRun(page);
    await seedSideChat(page);
    await page.reload();
    const box = page.getByRole("textbox", { name: "Message this task" });
    await expect(box).toBeVisible();
    await settle(page);
    await box.pressSequentially("Keep the retry to three attempts.", {
      delay: 35,
    });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(box).toHaveValue("");
    await settle(page);
    await planCard(page).locator("summary").click();
    await expect(planCard(page)).toHaveJSProperty("open", true);
    await settle(page);
    await planCard(page).locator("summary").click();
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect(page.locator('[data-ui-region="tool-panel"]')).toBeVisible();
    await settle(page);
    await page.getByRole("tab", { name: "Chat" }).click();
    await expect(page.getByText("Ask the agent on the side")).toBeVisible();
    await settle(page);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "More task actions" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await settle(page);
    await context.close();
  },
);

test("a message is copied whole from the action under it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  const message = page.locator('[data-variant="agent"]').filter({
    hasText: "I reviewed the repository profile.",
  });
  await message.hover();
  await message.getByRole("button", { name: "Copy message" }).click();
  await expect(message.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(
      "I reviewed the repository profile. The plan adds a readiness check.",
    );
  const copiedTip = message.locator(".ui-mac__tip").filter({
    hasText: "Copied",
  });
  await expect(copiedTip).toHaveCSS("opacity", "1");
  const text = (await message.getByText("I reviewed the repository profile.")
    .boundingBox())!;
  expect((await copiedTip.boundingBox())!.y).toBeGreaterThanOrEqual(
    text.y + text.height,
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

const copyBar = (message: Locator) => message.locator(".ui-mac__bar");

const animationName = (target: Locator) =>
  target.evaluate((element) => getComputedStyle(element).animationName);

test("copy lines up with the outer edge of your message and of a teammate's", async ({ page }) => {
  await open(page);
  const mine = page.locator('[data-variant="person"][data-mine]').filter({
    hasText: "Let's make onboarding feel straightforward.",
  });
  const theirs = page.locator('[data-variant="person"]:not([data-mine])')
    .filter({ hasText: "Please show missing checks together." });
  for (const message of [mine, theirs]) {
    await message.scrollIntoViewIfNeeded();
    await message.hover();
    await expect(copyBar(message)).toHaveCSS("opacity", "1");
  }
  const edges = async (message: Locator) => {
    const bubble = (await message.locator(":scope > div").first()
      .boundingBox())!;
    const glyph = (await message.locator(
      ".ui-mac__btn--copy .ui-mac__layer[data-on] .ui-mac__glyph",
    ).boundingBox())!;
    return {
      left: glyph.x - bubble.x,
      right: bubble.x + bubble.width - (glyph.x + glyph.width),
    };
  };
  expect(Math.abs((await edges(mine)).right)).toBeLessThanOrEqual(2);
  expect(Math.abs((await edges(theirs)).left)).toBeLessThanOrEqual(2);
  expect((await edges(mine)).left).toBeGreaterThan(20);
  expect((await edges(theirs)).right).toBeGreaterThan(20);
});

test(
  "copy shows on hover on a desktop and is a full touch target on a phone",
  async ({ page }, testInfo) => {
    await open(page);
    const message = page.locator('[data-variant="agent"]').filter({
      hasText: "I reviewed the repository profile.",
    });
    await message.scrollIntoViewIfNeeded();
    const button = message.getByRole("button", { name: "Copy message" });
    if (testInfo.project.name === "mobile") {
      await expect(copyBar(message)).toHaveCSS("opacity", "1");
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      return;
    }
    await page.mouse.move(0, 0);
    await expect(copyBar(message)).toHaveCSS("opacity", "0");
    await message.hover();
    await expect(copyBar(message)).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await expect(copyBar(message)).toHaveCSS("opacity", "0");
    await button.focus();
    await expect(copyBar(message)).toHaveCSS("opacity", "1");
  },
);

test("steps and messages slide in, and stay still when motion is reduced", async ({ page }) => {
  await openRun(page, "running", { revisions: world().revisions });
  await quietRun(page);
  const step = page.locator('[data-ui-component="runTimeline"] > li').first();
  const message = page.locator("[data-ui-message]").first();
  await page.reload();
  await expect(step).toBeVisible();
  expect(await animationName(step)).not.toBe("none");
  expect(await animationName(message)).not.toBe("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(step).toBeVisible();
  expect(await animationName(step)).toBe("none");
  expect(await animationName(message)).toBe("none");
});

test("a step group that is folded and opened again does not replay the slide", async ({ page }) => {
  await openRun(page, "running", { revisions: world().revisions });
  await quietRun(page);
  await page.reload();
  const step = page.locator('[data-ui-component="runTimeline"] > li').first();
  const toggle = page.locator('[data-slot="run-steps-toggle"]');
  await expect(step).toHaveAttribute("data-entering", "true");
  await toggle.click();
  await expect(step).toHaveCount(0);
  await toggle.click();
  await expect(step).toBeVisible();
  await expect(step).not.toHaveAttribute("data-entering");
  expect(await animationName(step)).toBe("none");
});

test(
  "recording: a step opens and the tool panel slides in",
  async ({ browser }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    test.setTimeout(laneBudgetMs(120_000));
    const phone = testInfo.project.name === "mobile";
    const size = phone
      ? { width: 390, height: 844 }
      : { width: 1440, height: 900 };
    const device = phone ? "phone" : "desktop";
    const context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      storageState: testInfo.project.use.storageState,
      viewport: size,
      hasTouch: phone,
      recordVideo: {
        dir: `${process.env.BAKERY_STILLS_DIR}/recording-steps-${device}`,
        size,
      },
    });
    const page = await context.newPage();
    await mockAuthenticatedSession(page);
    await openRun(page, "running", { revisions: world().revisions });
    await quietRun(page);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message this task" }))
      .toBeVisible();
    const step = page.locator(
      '[data-ui-component="runTimeline"] > li [data-slot="collapsible-trigger"]',
    ).first();
    await step.scrollIntoViewIfNeeded();
    await settle(page);
    if (!phone) {
      await page.locator('[data-variant="agent"]').first().hover();
      await settle(page);
      await page.emulateMedia({ colorScheme: "light" });
      await page.screenshot({
        path: `${process.env.BAKERY_STILLS_DIR}/message-copy-desktop-light.png`,
      });
    }
    await shootWindow(page, "step-card-closed", device);
    await step.click();
    await expect(step).toHaveAttribute("aria-expanded", "true");
    await settle(page);
    await shootWindow(page, "step-card-open", device);
    await page.getByRole("button", {
      name: phone ? "Tools" : "Run",
      exact: true,
    }).click();
    await expect(page.locator('[data-ui-region="tool-panel"]')).toBeVisible();
    await settle(page);
    await page.getByRole("tab", { name: "Changes" }).click();
    await settle(page);
    await context.close();
  },
);

test(
  "still: the task page when it needs an answer",
  async ({ page }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const phone = testInfo.project.name === "mobile";
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await open(page);
    await expect(page.getByRole("textbox", { name: "Message this task" }))
      .toBeVisible();
    await settle(page);
    await shootWindow(page, "rework-needs-you", phone ? "phone" : "desktop");
  },
);

test(
  "still: the run tool beside a working run",
  async ({ page }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const phone = testInfo.project.name === "mobile";
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await openRun(page, "running", { revisions: world().revisions });
    await quietRun(page);
    await seedRunOutput(page);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Message this task" }))
      .toBeVisible();
    await openRunTool(page);
    await expect(rawOutput(page)).toContainText("Opened the pull request");
    await settle(page);
    await shootWindow(page, "rework-run-tool", phone ? "phone" : "desktop");
  },
);

test("the thread view reaches the Run tool and its raw output", async ({ page }) => {
  await openRun(page, "running", { revisions: world().revisions });
  await quietRun(page);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message this task" }))
    .toBeVisible();
  await expect(runTool(page)).toHaveCount(0);
  const updates = page.getByRole("status", { name: "Run updates" });
  await expect(updates).toHaveAttribute("aria-live", "polite");
  await expect(updates).toHaveAttribute("aria-atomic", "true");
  await expect(updates).not.toBeEmpty();
  const run = await openRunTool(page);
  await expect(run).toBeVisible();
  await expect(rawOutput(page)).toBeVisible();
  await expect(rawOutput(page).getByRole("heading", { name: "Raw output" }))
    .toBeVisible();
});

test("a phone header keeps the status and the people on one line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const others = ["Robin Reviewer", "Sam Tester", "Kit Planner"].map((
    displayName,
    index,
  ) => ({
    principalId: `00000000-0000-4000-8000-0000000009a${index}`,
    principalType: "human",
    displayName,
  }));
  await open(page, world({ participants: [me, teammate, ...others] }));
  const status = page.locator('[data-ui-region="task-status"]');
  const people = page.locator('[data-ui-region="participants"]');
  await expect(status).toBeVisible();
  await expect(people.getByRole("listitem")).toHaveCount(3);
  const more = people.locator("[data-participants-more]");
  await expect(more).toContainText("+3");
  await expect(more).toContainText("Robin Reviewer");
  const statusBox = (await status.boundingBox())!;
  const peopleBox = (await people.boundingBox())!;
  expect(statusBox.height).toBeLessThan(32);
  expect(peopleBox.x).toBeGreaterThanOrEqual(statusBox.x + statusBox.width);
  expect(peopleBox.x + peopleBox.width).toBeLessThanOrEqual(390);
  expect(
    Math.abs(
      peopleBox.y + peopleBox.height / 2 -
        (statusBox.y + statusBox.height / 2),
    ),
  ).toBeLessThan(8);
  if (
    process.env.BAKERY_STILLS_DIR && test.info().project.name === "mobile"
  ) await shootWindow(page, "rework-people", "phone");
});

test(
  "still: a finished run, folded and with its steps shown",
  async ({ page }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const phone = testInfo.project.name === "mobile";
    const device = phone ? "phone" : "desktop";
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await openRun(page, "completed");
    await quietRun(page);
    await page.reload();
    await expect(runStepsToggle(page)).toBeVisible();
    await runStepsToggle(page).scrollIntoViewIfNeeded();
    await settle(page);
    await shootWindow(page, "rework-finished", device);
    await showRunSteps(page);
    await settle(page);
    await shootWindow(page, "rework-steps", device);
  },
);

test(
  "still: starting a run from the composer",
  async ({ page }, testInfo) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const phone = testInfo.project.name === "mobile";
    await page.setViewportSize(
      phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    const start = await openStartRun(
      page,
      { status: "ready", reasons: [] },
      { questions: [] },
    );
    await start.scrollIntoViewIfNeeded();
    await settle(page);
    await shootWindow(page, "rework-start-run", phone ? "phone" : "desktop");
  },
);

test("still: a blocked run that waits on one task", async ({ page }) => {
  await openRun(page, "blocked", {}, [], {
    blockedReason: "dependency_incomplete",
    blockingTasks: [blockingTask(1, "Charge the first payment")],
  });
  await expect(page.getByRole("link", { name: "Charge the first payment" }))
    .toBeVisible();
  await still(page, "task-page-blocked-one-task", undefined, {
    scrollTo: page.getByRole("heading", { name: "Current run" }),
  });
});

test("still: a blocked run that waits on several tasks", async ({ page }) => {
  await openRun(page, "blocked", {}, [], {
    blockedReason: "dependency_incomplete",
    blockingTasks: [
      blockingTask(1, "Charge the first payment"),
      blockingTask(2, "Email the receipt"),
      blockingTask(3, "Close the ledger"),
    ],
  });
  await expect(page.getByText("Waiting for 3 tasks to finish:"))
    .toBeVisible();
  await still(page, "task-page-blocked-several-tasks", undefined, {
    scrollTo: page.getByRole("heading", { name: "Current run" }),
  });
});

test("still: a blocked run whose reason Bakery does not know", async ({ page }) => {
  await openRun(page, "blocked", {}, [], {
    blockedReason: "capacity_unavailable",
    blockingTasks: [],
  });
  await expect(
    page.getByText("This run is blocked. Bakery does not know why."),
  ).toBeVisible();
  await still(page, "task-page-blocked-unknown-reason", undefined, {
    scrollTo: page.getByRole("heading", { name: "Current run" }),
  });
});

test("still: a blocked run", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await openRun(page, "blocked", {}, []);
  await expect(
    page.getByText("This run is waiting for another task to finish."),
  ).toBeVisible();
  await still(page, "task-page-blocked");
});

test("still: the two load failures together", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await open(page, world({ messagesStatus: 500, sectionsStatus: 500 }));
  await expect(page.getByText("The conversation could not be loaded."))
    .toBeVisible();
  await still(page, "task-page-load-failures");
});

test("still: the Current run line with Details open", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await openRun(page, "running");
  await openRunTool(page);
  await expect(page.getByTestId("run-id-row")).toBeVisible();
  await still(page, "task-page-run-details");
});

test("still: a patch open in the tool panel", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await openRun(page, "completed");
  await page.getByRole("link", { name: /Open artifact/ }).first().click();
  const panel = page.locator('[data-ui-region="tool-panel"]');
  await expect(panel.getByText("new").first()).toBeVisible();
  await still(page, "task-page-artifact-details");
});

test("still: the people with an unnamed teammate, and a disabled Send answer", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  await open(page);
  await showPlan(page);
  await expect(page.getByText("Choose an answer first.")).toBeVisible();
  await still(page, "task-page-people-and-answer");
});

async function openStartRun(
  page: Page,
  availability: { status: string; reasons: string[] },
  overrides: Partial<World> = {},
): Promise<Locator> {
  const state = world(overrides);
  await mockWorld(page, state);
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([{
        id: "fixed-coding",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: { minimumBudgetLimitUsd: null, ...availability },
      }].map((preset) => presetRead(preset))),
    }));
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("You approved plan, version 3")).toBeVisible();
  const start = page.getByRole("button", { name: "Start agent", exact: true });
  await expect(start).toBeVisible();
  return start;
}

for (
  const [name, availability] of [
    ["enabled", { status: "ready", reasons: [] }],
    [
      "not-ready",
      { status: "setup_required", reasons: ["coding_agent_unbound"] },
    ],
  ] as const
) {
  test(`still: Start run ${name}`, async ({ page }) => {
    test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
    const start = await openStartRun(page, {
      status: availability.status,
      reasons: [...availability.reasons],
    });
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Fixed coding",
    });
    await expect(start).toBeEnabled();
    await expect(start).toHaveAttribute("data-variant", "default");
    await still(page, `task-page-start-run-${name}`);
  });
}

test("still: Start run with no workflow chosen", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "",
  );
  await expect(start).toBeDisabled();
  await expect(page.getByText("Pick a workflow to start a run.")).toBeVisible();
  await still(page, "task-page-start-run-none");
});

test("still: Start run with a workflow chosen", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(start).toBeEnabled();
  await still(page, "task-page-start-run-chosen");
});

test("still: Start run with a request typed", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  if ((page.viewportSize()?.width ?? 0) > 743) {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await page.getByRole("textbox", { name: "What should this run do?" }).fill(
    "Add a retry to the uploader",
  );
  await expect(start).toBeEnabled();
  await still(page, "task-page-start-run-request");
});

test("still: brief open for editing after the last run ended", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  if ((page.viewportSize()?.width ?? 0) > 743) {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await openRun(page, "completed", { canWrite: true });
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("completed")]) }),
  );
  await page.route(
    `**/v1/runs/${runId}/requests/mine`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  for (
    const empty of [
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      `**/v1/runs/${runId}/checks*`,
      `**/v1/runs/${runId}/reviews*`,
      `**/v1/runs/${runId}/delivery-decisions*`,
      `**/v1/runs/${runId}/route-continuations`,
    ]
  ) await page.route(empty, (route) => route.fulfill({ json: page_([]) }));
  await page.reload();
  await expect(editBrief(page)).toBeVisible();
  await still(page, "task-page-brief-edit-offered");
  await editBrief(page).click();
  await expect(brief(page).getByLabel("Brief")).toBeVisible();
  await still(page, "task-page-brief-editing");
});

const startRunNotice = (page: Page) =>
  page.locator('[data-ui-region="start-run"]').locator(
    "[data-ui-component='taskSetupNotice'][tabindex='-1']",
    { hasText: "This workflow cannot start here yet" },
  );

test("a press with a requirement missing sends nothing and focuses the reasons", async ({ page }) => {
  const start = await openStartRun(page, {
    status: "setup_required",
    reasons: ["coding_agent_unbound"],
  });
  const runs: unknown[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: problem(409, "STATE_CONFLICT") });
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(start).toBeEnabled();
  await expect(start).toHaveAttribute("data-variant", "default");
  await expect(start).toHaveAccessibleDescription(
    /This workflow cannot start here yet/,
  );
  await start.click();
  await expect(startRunNotice(page)).toBeFocused();
  await expect(startRunNotice(page)).toHaveCSS("outline-style", "solid");
  await expect(startRunNotice(page)).toHaveCSS("outline-width", "2px");
  expect(runs).toHaveLength(0);
});

test("a press with a budget that is not an amount shows the error on the field and sends nothing", async ({ page }) => {
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  const runs: unknown[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: problem(409, "STATE_CONFLICT") });
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  const budget = page.getByRole("textbox", { name: /^Budget limit/ });
  await budget.fill("abc");
  await expect(page.getByText("Enter an amount from 0 to 200.")).toBeHidden();
  await start.click();
  await expect(page.getByText("Enter an amount from 0 to 200.")).toBeVisible();
  await expect(budget).toBeFocused();
  expect(runs).toHaveLength(0);
  await budget.fill("4");
  await expect(page.getByText("Enter an amount from 0 to 200.")).toBeHidden();
});

test("without spend limits Start run asks for no budget and sends none", async ({ page }) => {
  const start = await openStartRun(
    page,
    { status: "ready", reasons: [] },
    { spendLimits: false },
  );
  const runs: Record<string, unknown>[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: problem(409, "STATE_CONFLICT") });
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(page.getByRole("textbox", { name: /^Budget limit/ }))
    .toHaveCount(0);
  await start.click();
  await expect.poll(() => runs.length).toBe(1);
  expect(runs[0]).not.toHaveProperty("budgetLimitUsd");
});

test("a task with no repository profile keeps Start run disabled and says why", async ({ page }) => {
  const state = world();
  const start = await openStartRun(
    page,
    { status: "ready", reasons: [] },
    { task: { ...state.task, repositoryProfileId: null } },
  );
  const runs: unknown[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: problem(409, "STATE_CONFLICT") });
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await expect(start).toBeDisabled();
  await expect(
    page.locator('[data-ui-region="start-run"]').getByText(
      "This task has no repository profile, so a run cannot start.",
    ),
  ).toBeVisible();
  expect(runs).toHaveLength(0);
});

test("an expired approval hides Start a run, and Approve again brings it back", async ({ page }) => {
  const state = world({
    approvals: [
      approval(3, {
        status: "expired",
        decision: "approve",
        decidedBy: principalId,
        decidedAt: stamp(13),
        expiresAt: new Date(Date.parse(stamp(12)) + 7 * 86_400_000)
          .toISOString(),
      }),
    ],
  });
  await mockWorld(page, state);
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([{
        id: "fixed-coding",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: {
          minimumBudgetLimitUsd: null,
          status: "ready",
          reasons: [],
        },
      }].map((preset) => presetRead(preset))),
    }));
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await expect(page.locator('[data-ui-region="start-run"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start agent", exact: true }))
    .toHaveCount(0);
  await showPlan(page);
  await expect(plan(page)).toContainText("Approval expired");
  await page.getByRole("button", { name: "Approve again" }).click();
  await expect(page.locator('[data-ui-region="start-run"]')).toBeVisible();
  await still(page, "task-plan-approved-again");
  await expect(page.getByRole("button", { name: "Start agent", exact: true }))
    .toBeVisible();
});

test("still: an expired approval on a task already under way", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  const state = world({
    task: { ...baseTask, status: "active" },
    approvals: [
      approval(3, {
        status: "expired",
        decision: "approve",
        decidedBy: principalId,
        decidedAt: stamp(13),
        expiresAt: new Date(Date.parse(stamp(12)) + 7 * 86_400_000)
          .toISOString(),
      }),
    ],
  });
  await mockWorld(page, state);
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await showPlan(page);
  await expect(plan(page)).toContainText("Approval expired");
  await still(page, "task-plan-approval-expired");
  await page.getByRole("button", { name: "Approve again" }).click();
  await expect(page.getByText("You approved plan, version 3.")).toBeVisible();
  await expect(page.getByText(/Start the run when you are ready/)).toHaveCount(
    0,
  );
  await still(page, "task-plan-approved-again-underway");
});

test("a Start run press that beats the expiry says the approval expired", async ({ page }) => {
  const state = world();
  await mockWorld(page, state);
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([{
        id: "fixed-coding",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.fixedCoding.name",
        steps: [{ id: "implement", uses: "harness.implement" }],
        acceptsTarget: false,
        defaultBudgetLimitUsd: "5.00",
        availability: {
          minimumBudgetLimitUsd: null,
          status: "ready",
          reasons: [],
        },
      }].map((preset) => presetRead(preset))),
    }));
  const runs: unknown[] = [];
  await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    runs.push(route.request().postDataJSON());
    state.approvals = [
      approval(3, {
        status: "expired",
        decision: "approve",
        decidedBy: principalId,
        decidedAt: stamp(13),
        expiresAt: new Date(Date.parse(stamp(12)) + 7 * 86_400_000)
          .toISOString(),
      }),
    ];
    return route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problem(409, "STATE_CONFLICT", false, "approval_expired"),
    });
  });
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  await showPlan(page);
  await approve(page, 3).click();
  await expect(page.getByText("You approved plan, version 3")).toBeVisible();
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await page.getByRole("button", { name: "Start agent", exact: true }).click();
  await expect(
    page.getByText(
      "This approval expired, so the run did not start. Approve the plan again, then start the run.",
    ),
  ).toBeVisible();
  await expect(page.getByText(/Check the setup below/)).toHaveCount(0);
  expect(runs).toHaveLength(1);
  await page.reload();
  await expect(
    page.getByText(
      "This approval expired, so the run did not start. Approve the plan again, then start the run.",
    ),
  ).toBeVisible();
  await expect(page.locator('[data-ui-region="start-run"]')).toContainText(
    "This approval expired",
  );
  await expect(page.getByRole("button", { name: "Start agent", exact: true }))
    .toHaveCount(0);
  await still(page, "task-start-run-approval-expired");
});

test("still: Start run pressed with a requirement missing", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  const start = await openStartRun(page, {
    status: "setup_required",
    reasons: ["coding_agent_unbound"],
  });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await start.click();
  await expect(startRunNotice(page)).toBeFocused();
  await still(page, "task-page-start-run-not-ready-pressed");
});

test("still: Start run pressed with an invalid budget", async ({ page }) => {
  test.skip(!process.env.BAKERY_STILLS_DIR, "BAKERY_STILLS_DIR is not set");
  const start = await openStartRun(page, { status: "ready", reasons: [] });
  await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
    label: "Fixed coding",
  });
  await page.getByRole("textbox", { name: /^Budget limit/ }).fill("abc");
  await start.click();
  await expect(page.getByText("Enter an amount from 0 to 200.")).toBeVisible();
  await still(page, "task-page-start-run-budget-invalid");
});

// ---- what a blocked run says (design-ux, #57 item 13): the reason and the
// tasks the server sends, said plainly, and unknown said as unknown.

const blockingTask = (n: number, title: string) => ({
  id: `00000000-0000-4000-8000-${String(900 + n).padStart(12, "0")}`,
  title,
  status: "active",
});

test("a blocked run that names one task waits on it, with the title as a link", async ({ page }) => {
  const waiting = blockingTask(1, "Charge the first payment");
  await openRun(page, "blocked", {}, [], {
    blockedReason: "dependency_incomplete",
    blockingTasks: [waiting],
  });
  const sentence = page.getByText("Waiting for", { exact: false }).first();
  await expect(sentence).toContainText("to finish.");
  const link = page.getByRole("link", { name: waiting.title });
  await expect(link).toHaveAttribute("href", `/tasks/${waiting.id}`);
  await expect(
    page.getByText("This run is waiting for another task to finish."),
  ).toHaveCount(0);
});

test("a blocked run that names several tasks counts them and lists each as a link", async ({ page }) => {
  const waiting = [
    blockingTask(1, "Charge the first payment"),
    blockingTask(2, "Email the receipt"),
    blockingTask(3, "Close the ledger"),
  ];
  await openRun(page, "blocked", {}, [], {
    blockedReason: "dependency_incomplete",
    blockingTasks: waiting,
  });
  await expect(page.getByText("Waiting for 3 tasks to finish:"))
    .toBeVisible();
  for (const task of waiting) {
    await expect(page.getByRole("link", { name: task.title }))
      .toHaveAttribute("href", `/tasks/${task.id}`);
  }
  // The server caps the list, so the page says there may be more instead of
  // pretending the list is complete.
  await expect(page.getByText("and more")).toHaveCount(0);
});

test("a blocked run whose list is at the server's cap says there may be more", async ({ page }) => {
  const waiting = Array.from(
    { length: 25 },
    (_, index) => blockingTask(index + 1, `Waiting task ${index + 1}`),
  );
  await openRun(page, "blocked", {}, [], {
    blockedReason: "dependency_incomplete",
    blockingTasks: waiting,
  });
  await expect(page.getByText("Waiting for 25 tasks to finish:"))
    .toBeVisible();
  await expect(page.getByText("and more")).toBeVisible();
});

test("a blocked run whose reason the page does not know says it does not know", async ({ page }) => {
  await openRun(page, "blocked", {}, [], {
    blockedReason: "capacity_unavailable",
    blockingTasks: [],
  });
  await expect(
    page.getByText("This run is blocked. Bakery does not know why."),
  ).toBeVisible();
  await expect(
    page.getByText("This run is waiting for another task to finish."),
  ).toHaveCount(0);
});

/** Mentions in the task composer and the people they added (#73, UX revision 2). */
const ANA = "00000000-0000-4000-8000-0000000000a1";
const SAM = "00000000-0000-4000-8000-0000000000a2";
const messageBox = (page: Page) =>
  page.getByRole("textbox", { name: "Message this task" });
const refusal = (issues: { index: number; code: string }[]) => ({
  ...problem(422, "UNPROCESSABLE"),
  issues: issues.map(({ index, code }) => ({
    path: `/mentions/${index}`,
    code,
    message: code.replaceAll("_", " "),
  })),
});

test("typing @ opens the people you can mention: quiet rows, and one badge for anyone without access", async ({ page }) => {
  const state = await open(page);
  await messageBox(page).fill("@");
  const list = page.getByRole("listbox", { name: "People you can mention" });
  await expect(list).toBeVisible();
  await expect(list.getByRole("option", { name: "AR Ana Ruiz", exact: true }))
    .toBeVisible();
  await expect(
    list.getByRole("option", { name: "Sam Patel, no access yet" }),
  ).toBeVisible();
  // Sam (the writer may share) and Samir (someone else has to) both wear it.
  await expect(list.getByText("No access yet")).toHaveCount(2);
  // Anyone without access can be chosen, whether or not the writer may share.
  const asks = list.getByRole("option", {
    name: "Samir Okafor, no access yet",
  });
  await expect(asks).toBeVisible();
  await expect(asks).not.toHaveAttribute("aria-disabled", "true");
  await expect(
    page.getByText(
      "You can give access when you send.",
    ),
  ).toBeVisible();
  // The field's focus ring stays clear of the toolbar and its Send under it.
  const field = await messageBox(page).boundingBox();
  const send = await page.getByRole("button", { name: "Send", exact: true })
    .boundingBox();
  if (field === null || send === null) throw new Error("no boxes");
  expect(send.y - (field.y + field.height)).toBeGreaterThanOrEqual(4);
  await page.mouse.move(700, 100);
  await still(page, "mentions-picker");
  await messageBox(page).fill("Hi @sa");
  await expect.poll(() => state.searches).toContain("sa");
  await expect(list.getByRole("option", { name: "AR Ana Ruiz", exact: true }))
    .toHaveCount(0);
});

test("choosing a person writes @Name, shows who will be notified and what Send gives, and sends mentions", async ({ page }) => {
  const state = await open(page);
  await messageBox(page).fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" })
    .click();
  await expect(messageBox(page)).toHaveValue("Hi @Sam Patel ");
  await expect(page.getByText("Sam Patel · no access yet")).toBeVisible();
  await expect(
    page.getByText("Sam Patel can't see this conversation. Give them access?"),
  ).toBeVisible();
  await expect(
    page.getByText(
      "They will be able to read and reply in this conversation. Nothing else in the task is shared. This is the only access a mention can give here.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Don't mention Sam Patel" }),
  ).toBeVisible();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.mouse.move(700, 100);
  await still(page, "mentions-ready");
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(state.sent[0].body).toMatchObject({
    body: "Hi @Sam Patel",
    mentions: [SAM],
  });
});

test("the keys: arrows move, Enter chooses, Escape closes and keeps the text", async ({ page }) => {
  await open(page);
  const box = messageBox(page);
  await box.fill("@");
  await expect(page.getByRole("listbox")).toBeVisible();
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toHaveValue("@Sam Patel ");
  await box.press("End");
  await box.pressSequentially("@");
  await expect(page.getByRole("listbox")).toBeVisible();
  await box.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(box).toHaveValue("@Sam Patel @");
  // The third row has no access and the writer may not share: it is chosen too.
  await box.fill("@");
  await box.press("ArrowDown");
  await box.press("ArrowDown");
  await box.press("Enter");
  await expect(box).toHaveValue("@Samir Okafor ");
});

test("the message field owns the picker: a textbox with the listbox as its active-descendant while it shows", async ({ page }) => {
  await open(page);
  const box = messageBox(page);
  await expect(box).toHaveAttribute("aria-autocomplete", "list");
  await expect(box).not.toHaveAttribute("aria-controls", /.+/);
  await expect(box).not.toHaveAttribute("aria-activedescendant", /.+/);
  await box.fill("@");
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(box).toHaveAttribute(
    "aria-controls",
    await listbox.getAttribute("id"),
  );
  const active = await box.getAttribute("aria-activedescendant");
  expect(active).not.toBeNull();
  await expect(page.locator(`[id="${active}"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await box.press("Escape");
  await expect(box).not.toHaveAttribute("aria-controls", /.+/);
  await expect(box).not.toHaveAttribute("aria-activedescendant", /.+/);
});

test("editing the inserted name drops its chip; the chip's button takes the @ name off; a typed @name mentions nobody", async ({ page }) => {
  const state = await open(page);
  const box = messageBox(page);
  await box.fill("Hi @an");
  await page.getByRole("option", { name: "AR Ana Ruiz", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Remove mention of Ana Ruiz" }),
  ).toBeVisible();
  await box.fill("Hi @Ana Rui");
  await expect(
    page.getByRole("button", { name: "Remove mention of Ana Ruiz" }),
  ).toHaveCount(0);
  await box.fill("Hi @an");
  await page.getByRole("option", { name: "AR Ana Ruiz", exact: true }).click();
  await page.getByRole("button", { name: "Remove mention of Ana Ruiz" })
    .click();
  await expect(box).toHaveValue("Hi Ana Ruiz ");
  await box.fill("Thanks @Ana Ruiz");
  await expect(page.getByText("Will be notified")).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(state.sent[0].body).not.toHaveProperty("mentions");
});

test("a refused mention writes nothing: the draft stays, the name turns red, Send waits until it is removed", async ({ page }) => {
  const state = world();
  state.sendReply = (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      json: refusal([{ index: 0, code: "mention_not_member" }]),
    });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" })
    .click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  const alert = page.getByRole("alert").filter({ hasText: "Not sent." });
  await expect(alert).toHaveText(
    "Not sent. Sam Patel is no longer a member of Fixture Org. Remove the mention.",
  );
  await expect(box).toHaveValue("Hi @Sam Patel ");
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeDisabled();
  // A refused person gains nothing: the chip is the name only and no line
  // says Send gives them access.
  await expect(page.getByText("Sam Patel · no access yet")).toHaveCount(0);
  await expect(page.getByText(/Give them access\?/)).toHaveCount(0);
  await page.mouse.move(700, 100);
  await still(page, "mentions-refused");
  await page.getByRole("button", { name: "Remove mention of Sam Patel" })
    .click();
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeEnabled();
});

test("when the server says the writer may not share after all, nothing is sent and the block asks someone who can", async ({ page }) => {
  const state = world();
  state.sendReply = (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      json: refusal([{ index: 0, code: "mention_share_forbidden" }]),
    });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" })
    .click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect(
    page.getByText(
      "Not sent. Sam Patel can't see this conversation, and you can no longer give access to it.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Dana Lee or Omar Haddad can. Ask one of them here, or send without the mention.",
    ),
  ).toBeVisible();
  // Nothing is red: the draft stays and the block says what to do.
  await expect(page.getByRole("alert").filter({ hasText: "Not sent." }))
    .toHaveCount(0);
  await expect(box).toHaveValue("Hi @Sam Patel ");
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeDisabled();
  await expect(
    page.getByText(
      "Ask Dana Lee or Omar Haddad, or remove the mention to send.",
    ),
  )
    .toBeVisible();
  await page.mouse.move(700, 100);
  await still(page, "mentions-share-lost");
  await page.getByRole("button", { name: "Remove mention of Sam Patel" })
    .click();
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeEnabled();
});

test("a refusal that says the person has no access after all brings the offer back, starting Not sent", async ({ page }) => {
  const state = world();
  state.sendReply = (route, attempt) =>
    attempt === 1
      ? route.fulfill({
        status: 422,
        contentType: "application/problem+json",
        json: refusal([{ index: 0, code: "mention_no_thread_access" }]),
      })
      : route.fulfill({ status: 201, json: message(41, "user", "Hi") });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @an");
  await page.getByRole("option", { name: "AR Ana Ruiz", exact: true }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByText(
      "Not sent. Ana Ruiz can't see this conversation. Give them access?",
    ),
  ).toBeVisible();
  // Not the document's sentence, and not a red refusal with no way forward.
  await expect(page.getByText(/can't see this document/)).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "Not sent." }))
    .toHaveCount(0);
  await expect(page.getByText("Ana Ruiz · no access yet")).toBeVisible();
  await expect(box).toHaveValue("Hi @Ana Ruiz ");
  await page.mouse.move(700, 100);
  await still(page, "mentions-not-sent-offer");
  // The same button gives the access and sends.
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect.poll(() => state.sent.length).toBe(2);
  expect(state.sent[1].body).toMatchObject({ mentions: [ANA] });
});

test("the Not sent wording goes when the refused person is swapped for someone else", async ({ page }) => {
  const state = world();
  state.sendReply = (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      json: refusal([{ index: 0, code: "mention_no_thread_access" }]),
    });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @an");
  await page.getByRole("option", { name: "AR Ana Ruiz", exact: true }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByText(
      "Not sent. Ana Ruiz can't see this conversation. Give them access?",
    ),
  ).toBeVisible();
  // Swap her for Sam, who also needs access: no send involving Sam has failed.
  await page.getByRole("button", { name: "Remove mention of Ana Ruiz" })
    .click();
  await box.press("End");
  await box.pressSequentially("@sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" }).click();
  await expect(
    page.getByText("Sam Patel can't see this conversation. Give them access?", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText(/^Not sent\./)).toHaveCount(0);
  await page.mouse.move(700, 100);
  await still(page, "mentions-swapped-offer");
});

test("the Not sent wording of the cannot-share block goes the same way", async ({ page }) => {
  const state = world();
  state.sendReply = (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      json: refusal([{ index: 0, code: "mention_share_forbidden" }]),
    });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" }).click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect(
    page.getByText(
      "Not sent. Sam Patel can't see this conversation, and you can no longer give access to it.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remove mention of Sam Patel" })
    .click();
  await box.press("End");
  await box.pressSequentially("@sam");
  await page.getByRole("option", { name: "Samir Okafor, no access yet" })
    .click();
  await expect(
    page.getByText(
      "Samir Okafor can't see this conversation, and you can't give access to it.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByText(/^Not sent\./)).toHaveCount(0);
  await page.mouse.move(700, 100);
  await still(page, "mentions-swapped-block");
});

test("the other refusals use their own sentence, and several are counted", async ({ page }) => {
  const state = world();
  state.sendReply = (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      json: refusal([{ index: 0, code: "mention_not_member" }]),
    });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("@sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" })
    .click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect(page.getByRole("alert").filter({ hasText: "Not sent." }))
    .toHaveText(
      "Not sent. Sam Patel is no longer a member of Fixture Org. Remove the mention.",
    );
  state.sendReply = (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/problem+json",
      json: refusal([
        { index: 0, code: "mention_not_member" },
        { index: 1, code: "mention_not_member" },
      ]),
    });
  await box.press("End");
  await box.pressSequentially("@an");
  await page.getByRole("option", { name: "AR Ana Ruiz", exact: true }).click();
  await page.getByRole("button", { name: "Remove mention of Sam Patel" })
    .click();
  await box.press("End");
  await box.pressSequentially("@sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" })
    .click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect(page.getByRole("alert").filter({ hasText: "Not sent." }))
    .toHaveText(
      "Not sent. 2 people can't be mentioned. Remove the red names to send.",
    );
});

test("no one found, a failed read with Try again, and the limit of 20 people", async ({ page }) => {
  const state = await open(page);
  const box = messageBox(page);
  await box.fill("@zzz");
  await expect(page.getByText("No one found in Fixture Org.")).toBeVisible();
  state.candidatesStatus = 503;
  await box.fill("@sa");
  await expect(page.getByText("People could not be loaded.")).toBeVisible();
  state.candidatesStatus = 200;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("option", { name: /Sam Patel/ })).toBeVisible();
  // Twenty people in one message is the most there can be.
  state.candidates = Array.from({ length: 22 }, (_, index) => ({
    principalId: `00000000-0000-4000-8000-00000000b${
      String(index).padStart(3, "0")
    }`,
    displayName: `Person ${String(index + 1).padStart(2, "0")}`,
    hasAccess: true,
    gainsAccessOnSend: false,
  }));
  await box.fill("@");
  for (let index = 0; index < 20; index += 1) {
    await expect(page.getByRole("listbox")).toBeVisible();
    await box.press("Enter");
    await box.press("End");
    await box.pressSequentially("@");
  }
  await expect(
    page.getByText("You can mention up to 20 people in one message."),
  ).toBeVisible();
});

const NO_ACCESS = [
  "Ana Ruiz",
  "Sam Patel",
  "Lee Wu",
  "Kim Oh",
  "Dana Lee",
  "Omar Haddad",
];
const noAccessWorld = () =>
  world({
    candidates: NO_ACCESS.map((displayName, index) => ({
      principalId: `00000000-0000-4000-8000-0000000000d${index}`,
      displayName,
      hasAccess: false,
      gainsAccessOnSend: true,
    })),
  });

for (const count of [3, 6]) {
  test(`${count} people without access: one question that counts them, the chips are the only list`, async ({ page }) => {
    await open(page, noAccessWorld());
    const box = messageBox(page);
    for (const name of NO_ACCESS.slice(0, count)) {
      await box.press("End");
      await box.pressSequentially(`@${name.slice(0, 3)}`);
      await page.getByRole("option", { name: `${name}, no access yet` })
        .click();
    }
    await expect(
      page.getByText(
        `${count} people can't see this conversation. Give them access?`,
      ),
    ).toBeVisible();
    await expect(
      page.getByText("To leave someone out, remove their name above."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Give access to ${count} people and send`,
        exact: true,
      }),
    ).toBeVisible();
    // The chips name everyone; the offer lists no one a second time.
    await expect(page.getByRole("button", { name: /^Remove mention of / }))
      .toHaveCount(count);
    const offer = page.getByRole("status").filter({
      hasText: "Give them access?",
    });
    await expect(offer.getByRole("button")).toHaveCount(0);
    // The draft field grows with its text: nothing of it is cut off.
    const clipped = await box.evaluate((el) =>
      el.scrollHeight - el.clientHeight
    );
    expect(clipped, "the draft field clips its text").toBeLessThanOrEqual(1);
    await page.mouse.move(700, 100);
    await still(page, `mentions-several${count}`);
  });
}

test("while the access is being given and the message sent, the offer cannot be changed", async ({ page }) => {
  const state = world();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.sendReply = async (route) => {
    await gate;
    await route.fulfill({ status: 201, json: message(41, "user", "Hi") });
  };
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" }).click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  // The block is read-only: "Don't mention" would rewrite a draft already sent.
  await expect(page.getByRole("button", { name: "Don't mention Sam Patel" }))
    .toBeDisabled();
  release();
  await expect.poll(() => state.sent.length).toBe(1);
});

test("not mentioning someone keeps the name as words and drops the chip and the offer", async ({ page }) => {
  await open(page);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" }).click();
  await expect(box).toHaveValue("Hi @Sam Patel ");
  await page.getByRole("button", { name: "Don't mention Sam Patel" }).click();
  await expect(box).toHaveValue("Hi Sam Patel ");
  await expect(page.getByText("Sam Patel · no access yet")).toHaveCount(0);
  await expect(page.getByText(/Give them access\?/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeVisible();
  await page.mouse.move(700, 100);
  await still(page, "mentions-declined");
});

const DANA = "00000000-0000-4000-8000-0000000000e1";
const askWorld = (overrides: Partial<World> = {}) =>
  world({
    candidates: [
      {
        principalId: ANA,
        displayName: "Ana Ruiz",
        hasAccess: true,
        gainsAccessOnSend: false,
      },
      {
        principalId: "00000000-0000-4000-8000-0000000000a3",
        displayName: "Samir Okafor",
        hasAccess: false,
        gainsAccessOnSend: false,
      },
    ],
    ...overrides,
  });
const SAM_GRANT = {
  id: "00000000-0000-4000-8000-0000000000c1",
  conversationId,
  principalId: SAM,
  displayName: "Sam Patel",
  grantedById: ANA,
  grantedByName: "Ana Ruiz",
  sourceMessageId: "00000000-0000-4000-8000-000000000101",
  grantedAt: stamp(5),
  revokedAt: null,
  version: 4,
};

test("a person the writer may not give access to can be chosen: the block names who can be asked, and Ask swaps the mention", async ({ page }) => {
  const state = await open(page, askWorld());
  const box = messageBox(page);
  await box.fill("Hi @sam");
  await expect(
    page.getByText("Someone else has to give access. You will see who."),
  ).toBeVisible();
  await page.mouse.move(700, 100);
  await still(page, "mentions-picker-ask");
  await page.getByRole("option", { name: "Samir Okafor, no access yet" })
    .click();
  await expect(box).toHaveValue("Hi @Samir Okafor ");
  await expect(page.getByText("Samir Okafor · no access yet")).toBeVisible();
  await expect(
    page.getByText(
      "Samir Okafor can't see this conversation, and you can't give access to it.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Dana Lee or Omar Haddad can. Ask one of them here, or send without the mention.",
    ),
  ).toBeVisible();
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  const reason = page.getByText(
    "Ask Dana Lee or Omar Haddad, or remove the mention to send.",
  );
  await expect(reason).toBeVisible();
  const sendBox = await send.boundingBox();
  const reasonBox = await reason.boundingBox();
  expect(reasonBox!.y).toBeGreaterThanOrEqual(
    sendBox!.y + sendBox!.height - 1,
  );
  await page.mouse.move(700, 100);
  await still(page, "mentions-cannot-share");
  await page.getByRole("button", { name: "Ask Dana Lee" }).click();
  const line = "@Dana Lee can you give Samir Okafor access to this?";
  await expect(box).toHaveValue(`Hi Samir Okafor \n${line}`);
  // The new line is selected, so typing replaces it.
  await expect.poll(() =>
    box.evaluate((el: HTMLTextAreaElement) =>
      el.value.slice(el.selectionStart, el.selectionEnd)
    )
  ).toBe(line);
  await expect(page.getByText("Samir Okafor · no access yet")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove mention of Dana Lee" }))
    .toBeVisible();
  await expect(page.getByText(/you can't give access to it/)).toHaveCount(0);
  await expect(send).toBeEnabled();
  await page.mouse.move(700, 100);
  await still(page, "mentions-asked");
  await send.click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(state.sent[0].body).toMatchObject({ mentions: [DANA] });
});

test("when no one can be asked, the block says so and Send stays off", async ({ page }) => {
  await open(page, askWorld({ sharers: [] }));
  await messageBox(page).fill("@sam");
  await page.getByRole("option", { name: "Samir Okafor, no access yet" })
    .click();
  await expect(
    page.getByText(
      "No one in Fixture Org can give access to this conversation. Remove the mention to send.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Remove the mention to send.", { exact: true }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: /^Ask / })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeDisabled();
  await page.mouse.move(700, 100);
  await still(page, "mentions-nobody");
});

test("when the read of who can be asked fails, the block says so, can read again, and Send stays off", async ({ page }) => {
  const state = askWorld({ sharersStatus: 503 });
  await open(page, state);
  await messageBox(page).fill("@sam");
  await page.getByRole("option", { name: "Samir Okafor, no access yet" })
    .click();
  await expect(
    page.getByText(
      "We could not find who can give access. Try again, or remove the mention to send.",
    ),
  ).toBeVisible();
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  // The reason under Send stays while the read has failed.
  await expect(page.getByText("Remove the mention to send.", { exact: true }))
    .toBeVisible();
  await page.mouse.move(700, 100);
  await still(page, "mentions-sharers-failed");
  // It is not a dead end: Try again reads once more.
  state.sharersStatus = 200;
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    page.getByText(
      "Dana Lee or Omar Haddad can. Ask one of them here, or send without the mention.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask Dana Lee" }))
    .toBeVisible();
  await expect(send).toBeDisabled();
});

test("the way out of the block: Don't mention keeps the name as words; several people say how to leave someone out", async ({ page }) => {
  await open(page, askWorld());
  const box = messageBox(page);
  await box.fill("Hi @sam");
  await page.getByRole("option", { name: "Samir Okafor, no access yet" })
    .click();
  // After the Ask buttons, as in the offer.
  const ask = await page.getByRole("button", { name: "Ask Omar Haddad" })
    .boundingBox();
  const decline = page.getByRole("button", {
    name: "Don't mention Samir Okafor",
  });
  const declineBox = await decline.boundingBox();
  if (ask === null || declineBox === null) throw new Error("no boxes");
  // Its touch frame may overlap the buttons by a pixel or two; its middle is below them.
  expect(declineBox.y + declineBox.height / 2).toBeGreaterThanOrEqual(
    ask.y + ask.height,
  );
  await decline.click();
  await expect(box).toHaveValue("Hi Samir Okafor ");
  await expect(page.getByText("Samir Okafor · no access yet")).toHaveCount(0);
  await expect(page.getByText(/you can't give access to it/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true }))
    .toBeEnabled();
});

test("several people the writer may not share with: one caption, no second Don't mention", async ({ page }) => {
  const second = {
    principalId: "00000000-0000-4000-8000-0000000000a4",
    displayName: "Lee Wu",
    hasAccess: false,
    gainsAccessOnSend: false,
  };
  const state = askWorld();
  state.candidates.push(second);
  await open(page, state);
  const box = messageBox(page);
  for (const name of ["Samir Okafor", "Lee Wu"]) {
    await box.press("End");
    await box.pressSequentially(`@${name.slice(0, 3)}`);
    await page.getByRole("option", { name: `${name}, no access yet` })
      .click();
  }
  await expect(
    page.getByText(
      "2 people can't see this conversation, and you can't give access to them.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("To leave someone out, remove their name above."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Don't mention / }))
    .toHaveCount(0);
});

test("after a send that gave access: the line, Undo access, and what happened", async ({ page }) => {
  const state = world({ grants: [SAM_GRANT] });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" }).click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  const line = page.getByText(
    "Sent. Sam Patel can now read and reply in this conversation.",
  );
  await expect(line).toBeVisible();
  // Good news is not warning-coloured.
  const block = page.locator('[data-ui-component="accessOffer"]');
  await expect(block).toHaveAttribute("data-tone", "success");
  await page.mouse.move(700, 100);
  await still(page, "mentions-sent");
  // The undo fails first: the line stays, with what happened.
  state.revokeStatus = 503;
  await page.getByRole("button", { name: "Undo access" }).click();
  await expect(
    page.getByText("Access was not removed. Nothing changed. Try again."),
  ).toBeVisible();
  await expect(line).toBeVisible();
  // A failed undo keeps the warning colour.
  await expect(block).toHaveAttribute("data-tone", "warning");
  await page.mouse.move(700, 100);
  await still(page, "mentions-undo-failed");
  state.revokeStatus = 200;
  await page.getByRole("button", { name: "Undo access" }).click();
  const undone = page.getByText(
    "Access removed. Sam Patel can no longer open this conversation. Your message stays.",
  );
  await expect(undone).toBeVisible();
  await expect(block).toHaveAttribute("data-tone", "success");
  expect(state.revokes.at(-1)).toEqual({ principalId: SAM, ifMatch: '"v4"' });
  await page.mouse.move(700, 100);
  await still(page, "mentions-undone");
  // Typing again ends the block.
  await box.fill("Next");
  await expect(undone).toHaveCount(0);
});

test("a send that gave no access to anyone has no Undo, and typing ends the line", async ({ page }) => {
  const state = await open(page);
  const box = messageBox(page);
  await box.fill("Hi @an");
  await page.getByRole("option", { name: "AR Ana Ruiz", exact: true }).click();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  await expect(page.getByRole("button", { name: "Undo access" }))
    .toHaveCount(0);
  await expect(page.getByText(/^Sent\. /)).toHaveCount(0);
});

test("when the server fails while giving access, nothing is lost and the button tries again", async ({ page }) => {
  const state = world();
  state.sendReply = (route, attempt) =>
    attempt === 1
      ? route.fulfill({
        status: 400,
        contentType: "application/problem+json",
        json: problem(400, "VALIDATION_FAILED", false),
      })
      : route.fulfill({ status: 201, json: message(41, "user", "Hi") });
  await open(page, state);
  const box = messageBox(page);
  await box.fill("Hi @sa");
  await page.getByRole("option", { name: "Sam Patel, no access yet" }).click();
  await page.getByRole("button", { name: "Give access and send", exact: true })
    .click();
  await expect(
    page.getByText(
      "Not sent, and no access was given. Something went wrong on our side. Your message is still here. Sam Patel still can't see this conversation.",
    ),
  ).toBeVisible();
  await expect(box).toHaveValue("Hi @Sam Patel ");
  if ((page.viewportSize()?.width ?? 1440) >= 744) {
    const modes = await page.getByRole("radiogroup", { name: "Message intent" })
      .boundingBox();
    const retry = await page.getByRole("button", {
      name: "Try again: give access and send",
    }).boundingBox();
    const form = await page.locator('[data-ui-region="composer"]')
      .boundingBox();
    if (modes === null || retry === null || form === null) {
      throw new Error("no boxes");
    }
    expect(retry.x).toBeGreaterThanOrEqual(modes.x + modes.width);
    expect(retry.x + retry.width).toBeLessThanOrEqual(form.x + form.width + 1);
  }
  await page.mouse.move(700, 100);
  await still(page, "mentions-failed");
  await page.getByRole("button", {
    name: "Try again: give access and send",
    exact: true,
  }).click();
  await expect.poll(() => state.sent.length).toBe(2);
});

test("people a mention added: the link, the list, and taking access back after asking", async ({ page }) => {
  const state = world({
    canShare: true,
    grants: [{
      id: "00000000-0000-4000-8000-0000000000c1",
      conversationId,
      principalId: SAM,
      displayName: "Sam Patel",
      grantedById: ANA,
      grantedByName: "Ana Ruiz",
      sourceMessageId: "00000000-0000-4000-8000-000000000101",
      grantedAt: stamp(5),
      revokedAt: null,
      version: 4,
    }],
  });
  await open(page, state);
  await page.getByRole("button", { name: "1 person was added by a mention" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "People added to this conversation",
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(
      "They were mentioned here. They can read and reply in this conversation only.",
    ),
  ).toBeVisible();
  await expect(dialog.getByText("Sam Patel", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Mentioned by Ana Ruiz on /)).toBeVisible();
  // On a phone the buttons sit under the text, not beside it.
  const phone = (page.viewportSize()?.width ?? 1440) < 744;
  const text = await dialog.getByText(/Mentioned by Ana Ruiz on /)
    .boundingBox();
  const remove = await dialog.getByRole("button", {
    name: "Remove access for Sam Patel",
  }).boundingBox();
  if (text === null || remove === null) throw new Error("no boxes");
  if (phone) expect(remove.y).toBeGreaterThanOrEqual(text.y + text.height - 1);
  await page.mouse.move(700, 100);
  await still(page, "mentions-added");
  await dialog.getByRole("button", { name: "Remove access for Sam Patel" })
    .click();
  const confirm = page.getByRole("alertdialog");
  await expect(
    confirm.getByText("Remove Sam Patel's access to this conversation?"),
  )
    .toBeVisible();
  await expect(
    confirm.getByText(
      "Sam Patel will no longer be able to read or reply here. Their messages stay.",
    ),
  ).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Remove access" }).click();
  await expect.poll(() => state.revokes.length).toBe(1);
  expect(state.revokes[0]).toEqual({ principalId: SAM, ifMatch: '"v4"' });
  await expect(page.getByText("Removed Sam Patel's access.")).toBeVisible();
  await expect(dialog.getByText("No one was added by a mention."))
    .toBeVisible();
});

test("Show message for a message that is not loaded says how to load it", async ({ page }) => {
  const state = world({
    canShare: true,
    grants: [{
      id: "00000000-0000-4000-8000-0000000000c1",
      conversationId,
      principalId: SAM,
      displayName: "Sam Patel",
      grantedById: ANA,
      grantedByName: "Ana Ruiz",
      // An older message the page has not loaded.
      sourceMessageId: "00000000-0000-4000-8000-000000000999",
      grantedAt: stamp(5),
      revokedAt: null,
      version: 4,
    }],
  });
  await open(page, state);
  await page.getByRole("button", { name: "1 person was added by a mention" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "People added to this conversation",
  });
  await dialog.getByRole("button", { name: "Show message" }).click();
  await expect(
    dialog.getByText(
      "That message is not loaded yet. Use Load earlier messages at the top of the conversation, then try again.",
    ),
  ).toBeVisible();
  // A conversation has no threads to open.
  await expect(dialog.getByText(/thread/)).toHaveCount(0);
  await page.mouse.move(700, 100);
  await still(page, "mentions-added-not-shown");
});

test("a change to someone's access is said plainly, and the link is for people who may share", async ({ page }) => {
  const grant = {
    id: "00000000-0000-4000-8000-0000000000c1",
    conversationId,
    principalId: SAM,
    displayName: "Sam Patel",
    grantedById: ANA,
    grantedByName: "Ana Ruiz",
    sourceMessageId: null,
    grantedAt: stamp(5),
    revokedAt: null,
    version: 4,
  };
  const state = world({ canShare: true, grants: [grant], revokeStatus: 412 });
  await open(page, state);
  await page.getByRole("button", { name: "1 person was added by a mention" })
    .click();
  await page.getByRole("button", { name: "Remove access for Sam Patel" })
    .click();
  await page.getByRole("alertdialog").getByRole("button", {
    name: "Remove access",
  }).click();
  await expect(
    page.getByText(
      "Sam Patel's access changed just now. The list is up to date.",
    ),
  ).toBeVisible();
  const reader = await page.context().newPage();
  await mockAuthenticatedSession(reader);
  await mockWorld(reader, world({ canShare: false, grants: [grant] }));
  await reader.goto(`/tasks/${taskId}`);
  await expect(conversation(reader)).toBeVisible();
  await expect(reader.getByRole("button", { name: /added by a mention/ }))
    .toHaveCount(0);
  await reader.close();
});

const requestFixture = (extra: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000701",
  runId,
  stepKey: "build.review",
  questionId: null,
  artifactVersionId: null,
  intent: "fyi",
  recipient: { principalId, displayName: "Alex Builder" },
  askedBy: { principalId: otherPrincipalId, displayName: "Dana Teammate" },
  askedByKind: "person",
  note: null,
  neededBy: null,
  status: "open",
  expiresAt: "2026-02-08T10:00:00.000Z",
  ownerFallback: false,
  fallbackForName: null,
  audience: null,
  createdAt: stamp(20),
  updatedAt: stamp(20),
  version: 1,
  nextAsk: null,
  passedOn: false,
  ...extra,
});

const OLDER_RUN = "00000000-0000-4000-8000-000000000077";

async function openRequests(
  page: Page,
  requests: Record<string, unknown>[],
  overrides: Partial<World> = {},
  setup: {
    readonly runListStatus?: number;
    readonly olderRun?: Record<string, unknown>;
  } = {},
) {
  const restarts: unknown[] = [];
  const reads = { current: 0, older: 0 };
  const state = world({
    task: { ...baseTask, status: "active", currentRunId: runId },
    revisions: [],
    approvals: [],
    questions: [],
    ...overrides,
  });
  await mockWorld(page, state);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: runFixture("running") }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: page_([stepFixture]) }),
  );
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) =>
      setup.runListStatus === undefined
        ? route.fulfill({
          json: setup.olderRun === undefined
            ? page_([runFixture("running")])
            : new URL(route.request().url()).searchParams.has("cursor")
            ? page_([{ ...runFixture("completed"), id: OLDER_RUN }])
            : { items: [runFixture("running")], nextCursor: "older" },
        })
        : route.fulfill({
          status: setup.runListStatus,
          contentType: "application/problem+json",
          json: problem(setup.runListStatus, "AUTH_FORBIDDEN"),
        }),
  );
  await page.route(
    `**/v1/runs/${OLDER_RUN}/requests/mine`,
    (route) => {
      reads.older += 1;
      return route.fulfill({
        json: { requests: setup.olderRun ? [setup.olderRun] : [] },
      });
    },
  );
  await page.route(
    `**/v1/runs/${runId}/requests/mine`,
    (route) => {
      reads.current += 1;
      return route.fulfill({ json: { requests } });
    },
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: page_([patchArtifact]) }),
  );
  await page.route(
    `**/v1/artifacts/${patchArtifact.id}/versions*`,
    (route) =>
      route.fulfill({
        json: page_([
          versionFixture(
            patchArtifact,
            patchArtifact.currentVersionId,
            2,
            "text/x-diff",
            40,
          ),
        ]),
      }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps/build.review/takeover`,
    (route) => {
      restarts.push(route.request().postDataJSON());
      return route.fulfill({ json: stepFixture });
    },
  );
  await page.goto(`/tasks/${taskId}`);
  const asked = page.locator('[data-ui-region="requests-for-you"]');
  await expect(asked).toBeVisible();
  return { asked, restarts, reads };
}

test.describe("what someone was asked, on the task page", () => {
  test("a review request opens the version it asks about", async ({ page }) => {
    const { asked } = await openRequests(page, [
      requestFixture({
        intent: "review",
        artifactVersionId: patchArtifact.currentVersionId,
        note: "Please check the retry path.",
      }),
    ]);
    await expect(asked).toContainText("Dana Teammate asked you to review");
    await expect(asked).toContainText("Please check the retry path.");
    await expect(asked.getByRole("link", { name: "Open the document" }))
      .toHaveAttribute(
        "href",
        new RegExp(
          `/tasks/${taskId}/artifacts/${patchArtifact.id}\\?version=${patchArtifact.currentVersionId}`,
        ),
      );
    await still(page, "request-review");
  });

  test("a request an agent made says it is the agent's action", async ({ page }) => {
    const { asked } = await openRequests(page, [
      requestFixture({ intent: "fyi", askedByKind: "agent" }),
      requestFixture({
        id: "00000000-0000-4000-8000-000000000899",
        intent: "fyi",
      }),
    ]);
    const items = asked.locator("[data-request-id]");
    await expect(items.first()).toContainText("Agent's action");
    await expect(items.nth(1)).not.toContainText("Agent's action");
    await still(page, "request-agent-action", asked);
  });

  test("an answer request goes to the question", async ({ page }) => {
    const { asked } = await openRequests(page, [
      requestFixture({ intent: "answer", questionId: question().id }),
    ], { questions: [question()] });
    await asked.getByRole("button", { name: "Go to the question" }).click();
    await expect(page.locator(`[data-question-id="${question().id}"]`).first())
      .toBeFocused();
  });

  test("a take over request starts the step again with the note", async ({ page }) => {
    const { asked, restarts } = await openRequests(page, [
      requestFixture({ intent: "take_over" }),
    ]);
    await asked.getByRole("textbox", { name: /Note for the step/ })
      .fill("Use the new key.");
    await asked.getByRole("button", { name: "Start the step again" }).click();
    await expect.poll(() => restarts).toEqual([
      { mode: "restart", note: "Use the new key." },
    ]);
  });

  test("someone who cannot list runs still sees what they were asked", async ({ page }) => {
    const { asked } = await openRequests(page, [requestFixture()], {}, {
      runListStatus: 403,
    });
    await expect(asked).toContainText("Dana Teammate wants you to see this");
    await expect(page.getByText("What you were asked did not load."))
      .toHaveCount(0);
  });

  test("answering closes the request without a reload", async ({ page }) => {
    const request = requestFixture({
      intent: "answer",
      questionId: question().id,
    });
    const { asked } = await openRequests(page, [request], {
      questions: [question()],
    });
    await asked.getByRole("button", { name: "Go to the question" }).click();
    const card = page.locator(
      `[data-ui-component="questionCard"][data-question-id="${question().id}"]`,
    );
    await card.getByRole("radio", { name: "Bakery only" }).check();
    request.status = "answered";
    await card.getByRole("button", { name: "Send answer" }).click();
    await hidePlan(page);
    await expect(asked).toContainText("You answered this.");
    await expect(asked.getByRole("button", { name: "Go to the question" }))
      .toHaveCount(0);
  });

  test("approving closes the request without a reload", async ({ page }) => {
    const request = requestFixture({
      intent: "approve",
      questionId: approval(1).id,
    });
    const { asked } = await openRequests(page, [request], {
      approvals: [
        approval(1, {
          subjectType: "run_step",
          subjectId: runId,
          runId,
          scope: { stage: "step" },
        }),
      ],
    });
    await asked.getByRole("button", { name: "Review and decide" }).click();
    const pane = page.locator('[data-ui-region="step-approval"]');
    await expect(pane).toBeVisible();
    request.status = "answered";
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(asked).toContainText("You answered this.");
  });

  test("a request on an older run is still shown", async ({ page }) => {
    const { asked } = await openRequests(page, [requestFixture()], {}, {
      olderRun: requestFixture({
        id: "00000000-0000-4000-8000-000000000709",
        runId: OLDER_RUN,
        intent: "review",
        artifactVersionId: patchArtifact.currentVersionId,
        note: "From last week.",
      }),
    });
    await expect(asked).toContainText("From last week.");
  });

  test("information only asks nothing, so it names no deadline", async ({ page }) => {
    const { asked } = await openRequests(page, [requestFixture()]);
    await expect(asked).toContainText("Nothing to do.");
    await expect(asked).not.toContainText("Silence is never approval.");
  });

  test("a run list that fails is said, with a way to try again", async ({ page }) => {
    const { asked } = await openRequests(page, [requestFixture()], {}, {
      runListStatus: 500,
    });
    await expect(asked).toContainText("Dana Teammate wants you to see this");
    await expect(page.getByText("What you were asked did not load."))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" }).first())
      .toBeVisible();
  });

  test("a chat message re-reads only runs that can have changed", async ({ page }) => {
    const { asked, reads } = await openRequests(page, [requestFixture()], {}, {
      olderRun: requestFixture({
        id: "00000000-0000-4000-8000-000000000709",
        runId: OLDER_RUN,
        status: "handled",
        note: "Done last week.",
      }),
    });
    await expect(asked).toContainText("Done last week.");
    const before = { ...reads };
    await page.getByRole("textbox", { name: "Message this task" })
      .fill("Any news?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => reads.current).toBeGreaterThan(before.current);
    expect(reads.older).toBe(before.older);
  });

  test("an FYI and the closed states say where things stand", async ({ page }) => {
    const { asked } = await openRequests(page, [
      requestFixture({
        audience: { roleKey: null, groupId: null, name: "Design reviewers" },
      }),
      requestFixture({
        id: "00000000-0000-4000-8000-000000000702",
        intent: "approve",
        status: "expired",
      }),
      requestFixture({
        id: "00000000-0000-4000-8000-000000000703",
        intent: "review",
        status: "withdrawn",
      }),
      requestFixture({
        id: "00000000-0000-4000-8000-000000000704",
        intent: "answer",
        status: "handled",
      }),
    ]);
    await expect(asked).toContainText(
      "Dana Teammate wants Design reviewers to see this",
    );
    await expect(asked).toContainText("Nothing to do.");
    await expect(asked).toContainText(
      "Expired: nobody answered by Feb 8, 2026.",
    );
    await expect(asked).toContainText("Dana Teammate withdrew this request.");
    await expect(asked).toContainText("This has been handled.");
    await expect(asked.getByRole("button")).toHaveCount(0);
    await still(page, "request-closed");
  });
});

const waitingRequest = (extra: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000801",
  runId,
  stepKey: "build.ask",
  questionId: null,
  artifactVersionId: null,
  intent: "review",
  recipient: { principalId: otherPrincipalId, displayName: "Dana Teammate" },
  askedBy: null,
  askedByKind: "workflow",
  note: null,
  neededBy: null,
  status: "open",
  expiresAt: "2026-02-08T10:00:00.000Z",
  ownerFallback: false,
  fallbackForName: null,
  audience: null,
  createdAt: stamp(20),
  updatedAt: stamp(20),
  version: 1,
  nextAsk: null,
  passedOn: false,
  ...extra,
});

async function openWaiting(page: Page, requests: unknown[], status = 200) {
  await page.route(
    `**/v1/runs/${runId}/requests`,
    (route) =>
      status === 200 ? route.fulfill({ json: { requests } }) : route.fulfill({
        status,
        contentType: "application/problem+json",
        json: problem(status, "INTERNAL_ERROR"),
      }),
  );
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("running")]) }),
  );
  await openRun(page, "running");
  return page.locator('[data-ui-region="waiting-for"]');
}

test.describe("who a run is waiting for", () => {
  test("a re-read that times out keeps who the run waits for and no error", async ({ page }) => {
    await page.clock.install();
    const waiting = await openWaiting(page, [waitingRequest()]);
    await expect(waiting).toContainText("Waiting for Dana Teammate.");
    let timeouts = 0;
    await page.route(`**/v1/runs/${runId}/requests`, (route) => {
      timeouts += 1;
      return route.fulfill({
        status: 504,
        contentType: "application/problem+json",
        json: problem(504, "DEPENDENCY_TIMEOUT", true),
      });
    });
    await expect.poll(async () => {
      await page.clock.runFor(16_000);
      await page.evaluate(() => {
        globalThis.dispatchEvent(new Event("offline"));
        globalThis.dispatchEvent(new Event("online"));
      });
      return timeouts;
    }).toBeGreaterThan(0);
    await page.clock.runFor(1_000);
    await expect(waiting).toContainText("Waiting for Dana Teammate.");
    await expect(page.getByText("Who this run is waiting for did not load."))
      .toHaveCount(0);
  });

  test("the run says who is asked, who is next and when it expires", async ({ page }) => {
    const waiting = await openWaiting(page, [
      waitingRequest({
        nextAsk: {
          dueAt: "2026-02-02T12:00:00.000Z",
          askedAt: null,
          who: "Administrators",
        },
      }),
    ]);
    await expect(waiting).toContainText("Waiting for Dana Teammate.");
    await expect(waiting).toContainText("Administrators will be asked.");
    await expect(waiting).toContainText("Expires Feb 8, 2026.");
    await still(page, "run-waiting-next");
    const help = waiting.getByRole("button", { name: "About expiry" });
    await help.scrollIntoViewIfNeeded();
    await page.evaluate(() =>
      new Promise((settled) =>
        requestAnimationFrame(() => requestAnimationFrame(settled))
      )
    );
    await help.click();
    await expect(
      page.getByText("Bakery never treats silence as approval."),
    ).toBeVisible();
  });

  test("a passed on request and a missing name are both said", async ({ page }) => {
    const waiting = await openWaiting(page, [
      waitingRequest({
        nextAsk: {
          dueAt: "2026-02-02T12:00:00.000Z",
          askedAt: "2026-02-02T12:01:00.000Z",
          who: "Lee Reviewer",
        },
      }),
      waitingRequest({
        id: "00000000-0000-4000-8000-000000000802",
        recipient: {
          principalId: principalId,
          displayName: "Lee Reviewer",
        },
        passedOn: true,
        createdAt: "2026-02-02T12:01:00.000Z",
        fallbackForName: "Design reviewers",
      }),
    ]);
    await expect(waiting).toContainText("Dana Teammate did not answer.");
    await expect(waiting).toContainText("The request went to Lee Reviewer at");
    await expect(waiting).toContainText(
      "Design reviewers could not be found, so the workflow owner, Lee Reviewer, was asked instead.",
    );
    await still(page, "run-waiting-passed");
  });

  test("an expired request says the run needs a person", async ({ page }) => {
    const waiting = await openWaiting(page, [
      waitingRequest({ status: "expired" }),
    ]);
    await expect(waiting).toContainText(
      /Expired: nobody answered by Feb 8, 2026\./,
    );
    await still(page, "run-waiting-expired");
  });

  test("a run nobody answered in time ends needing a person", async ({ page }) => {
    await page.route(
      `**/v1/runs/${runId}/requests`,
      (route) =>
        route.fulfill({
          json: { requests: [waitingRequest({ status: "expired" })] },
        }),
    );
    await page.route(
      (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
      (route) => route.fulfill({ json: page_([runFixture("needs_human")]) }),
    );
    for (
      const pattern of [
        "**/v1/runs/*/delivery-decisions*",
        "**/v1/runs/*/reviews*",
        "**/v1/runs/*/checks*",
        "**/v1/approvals?*",
        "**/v1/pull-requests?*",
      ]
    ) {
      await page.route(pattern, (route) => route.fulfill({ json: page_([]) }));
    }
    await openRun(page, "needs_human", {
      capabilities: ["pause", "resume", "cancel", "interrupt"].map((
        action,
      ) => ({
        action,
        canRequest: false,
        reason: "already_terminal",
      })),
    }, [{
      ...stepFixture,
      stepKey: "build.ask",
      iteration: 0,
      status: "needs_human",
      output: { outcome: "expired", asked: 1 },
    }], { finishedAt: "2026-02-08T10:00:00.000Z" });
    await expect(page.getByText("Needs input", { exact: true }).first())
      .toBeVisible();
    await expect(page.locator('[data-ui-region="waiting-for"]')).toContainText(
      "Expired: nobody answered by Feb 8, 2026. This run needs a person.",
    );
    await expect(page.locator('[data-ui-region="steering-unsupported"]'))
      .toHaveCount(0);
    await expect(page.getByText("A run is in progress.")).toHaveCount(0);
    await still(page, "run-needs-human");
  });

  for (const status of [403, 404]) {
    test(`a reader refused with ${status} sees nothing and no error`, async ({ page }) => {
      const refused = page.waitForResponse((response) =>
        response.url().endsWith(`/v1/runs/${runId}/requests`)
      );
      const waiting = await openWaiting(page, [], status);
      expect((await refused).status()).toBe(status);
      await expect(page.getByRole("heading", { name: "Current run" }))
        .toBeVisible();
      await expect(waiting).toHaveCount(0);
      await expect(page.getByText("Who this run is waiting for did not load."))
        .toHaveCount(0);
    });
  }

  test("two waiting steps are captioned like the step list", async ({ page }) => {
    const waiting = await openWaiting(page, [
      waitingRequest({ stepKey: "plan.ask" }),
      waitingRequest({
        id: "00000000-0000-4000-8000-000000000803",
        stepKey: "implement",
      }),
    ]);
    await expect(waiting).toContainText("Plan ask");
    await expect(waiting).toContainText("Implement");
  });

  test("a failed read is said with its own way to load it again", async ({ page }) => {
    await openWaiting(page, [], 500);
    await expect(
      page.getByText("Who this run is waiting for did not load."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Load it again" }))
      .toBeVisible();
  });
});

test.describe("workflow proposals", () => {
  const card = (page: Page) =>
    page.locator(`[data-proposal-id="${proposalId}"]`);
  const accept = (page: Page) =>
    card(page).getByRole("button", { name: "Accept as a draft" });
  const reject = (page: Page) =>
    card(page).getByRole("button", { name: "Reject", exact: true });

  async function openProposal(
    page: Page,
    overrides: Partial<World> & { change?: Record<string, unknown> } = {},
  ) {
    const { change, ...rest } = overrides;
    const state = world({
      proposals: [proposal(change)],
      ...rest,
    });
    await open(page, state);
    await expect(card(page)).toBeVisible();
    return state;
  }

  test("a waiting proposal shows what it would save and what each button does", async ({ page }) => {
    await openProposal(page);
    await expect(
      card(page).getByRole("heading", {
        name: "Proposed workflow: Release checklist",
      }),
    ).toBeVisible();
    await expect(card(page)).toContainText("Waiting for you");
    await expect(card(page)).toContainText(
      "3 steps. It starts with “Write the brief”.",
    );
    await expect(card(page).getByRole("list", { name: "Proposed steps" }))
      .toContainText("Review it");
    await expect(card(page)).toContainText(
      "Accepting saves it as a draft. Nothing runs and nothing is published.",
    );
    await expect(accept(page)).toBeEnabled();
    await expect(reject(page)).toBeEnabled();
    await still(page, "proposal-waiting");
  });

  test("a proposal that changes a draft says so and replaces on accept", async ({ page }) => {
    await openProposal(page, {
      change: {
        workflowId: "00000000-0000-4000-8000-000000000040",
        baseDraftVersion: 2,
      },
    });
    await expect(
      card(page).getByRole("heading", {
        name: "Proposed change to “Release checklist”",
      }),
    ).toBeVisible();
    await expect(card(page)).toContainText(
      "Accepting replaces what the draft holds now.",
    );
    await expect(
      card(page).getByRole("button", { name: "Accept the change" }),
    ).toBeEnabled();
  });

  test("a change to a draft lists the steps it touches and says what stays", async ({ page }) => {
    await openProposal(page, {
      change: {
        workflowId: "00000000-0000-4000-8000-000000000040",
        baseDraftVersion: 2,
        stepChanges: [
          {
            stepId: "review",
            change: "added",
            before: null,
            after: proposedSteps[2],
            previousStepId: "build",
          },
          {
            stepId: "build",
            change: "changed",
            before: { id: "build", uses: "agent.work", name: "Build it" },
            after: proposedSteps[1],
            previousStepId: "brief",
          },
          {
            stepId: "polish",
            change: "removed",
            before: { id: "polish", uses: "agent.work", name: "Polish" },
            after: null,
            previousStepId: "review",
          },
        ],
      },
    });
    await expect(card(page)).toContainText("3 changes to the draft.");
    await expect(card(page)).toContainText("The other 1 step stays as it is.");
    const list = card(page).getByRole("list", { name: "Proposed changes" });
    await expect(list).toContainText("Review it");
    await expect(list).toContainText("After “Build the change”");
    await expect(list).toContainText("Build it → Build the change");
    await expect(list).toContainText("Polish");
    await expect(list.getByText("+", { exact: true })).toBeVisible();
    await expect(list.getByText("~", { exact: true })).toBeVisible();
    await expect(list.getByText("−", { exact: true })).toBeVisible();
    await expect(list.getByText("Added")).toBeVisible();
    await expect(list.getByText("Changed")).toBeVisible();
    await expect(list.getByText("Removed")).toBeVisible();
    await expect(card(page).getByRole("list", { name: "Proposed steps" }))
      .toHaveCount(0);
    await still(page, "proposal-diff");
    await card(page).getByRole("button", { name: "Show the whole workflow" })
      .click();
    await expect(card(page).getByRole("list", { name: "Proposed steps" }))
      .toContainText("Write the brief");
    await expect(card(page).getByRole("list", { name: "Proposed changes" }))
      .toHaveCount(0);
  });

  test("a proposal sits under the message that made it", async ({ page }) => {
    await openProposal(page);
    const owner = await page.getByText("I reviewed the repository profile")
      .boundingBox();
    const next = await page.getByText("Please show missing checks together.")
      .boundingBox();
    const placed = await card(page).boundingBox();
    expect(placed?.y).toBeGreaterThan(owner?.y ?? Infinity);
    expect(placed?.y).toBeLessThan(next?.y ?? -Infinity);
  });

  test("a proposal for a Bakery-managed workflow offers a copy instead of accepting", async ({ page }) => {
    const copies: unknown[] = [];
    const stepChanges = [{
      stepId: "review",
      change: "added",
      before: null,
      after: proposedSteps[2],
      previousStepId: "build",
    }];
    const state = world({
      role: "admin",
      proposals: [proposal({
        workflowId: "00000000-0000-4000-8000-000000000050",
        baseDraftVersion: null,
        targetManaged: true,
        stepChanges,
      })],
    });
    await page.route(
      (url) =>
        url.pathname === "/v1/workflows/00000000-0000-4000-8000-000000000050",
      (route) =>
        route.fulfill({
          json: {
            id: "00000000-0000-4000-8000-000000000050",
            slug: "release-train",
            name: "Release train",
            description: "Ships a release.",
            activeVersionId: "00000000-0000-4000-8000-000000000052",
            enabled: true,
            createdAt: stamp(1),
            updatedAt: stamp(1),
            version: 1,
            origin: {
              kind: "catalog",
              catalogKey: "release-train",
              catalogVersion: 1,
              sourceWorkflowId: null,
              sourceVersionId: null,
              sourceDigest: null,
            },
          },
        }),
    );
    await page.route(
      (url) =>
        url.pathname ===
          "/v1/workflows/00000000-0000-4000-8000-000000000050/versions",
      (route) =>
        route.fulfill({
          json: page_([{
            id: "00000000-0000-4000-8000-000000000052",
            workflowId: "00000000-0000-4000-8000-000000000050",
            revision: 3,
            sourceYaml: "",
            normalizedSpec: { kind: "fixed", steps: proposedSteps.slice(0, 2) },
            originKind: "person",
            originProposalId: null,
            originConversationId: null,
            digest: "03".repeat(32),
            status: "published",
            createdBy: principalId,
            createdAt: stamp(1),
            updatedAt: stamp(1),
            version: 1,
            starts: [],
          }]),
        }),
    );
    await page.route(
      (url) => url.pathname === "/v1/workflows",
      (route) => {
        if (route.request().method() === "POST") {
          const input = route.request().postDataJSON() as { name: string };
          copies.push(input);
          return route.fulfill({
            status: 201,
            json: {
              id: "00000000-0000-4000-8000-000000000051",
              slug: "release-train-copy",
              name: input.name,
              description: "Ships a release.",
              activeVersionId: null,
              enabled: true,
              createdAt: stamp(6),
              updatedAt: stamp(6),
              version: 1,
              origin: {
                kind: "authored",
                catalogKey: null,
                catalogVersion: null,
                sourceWorkflowId: null,
                sourceVersionId: null,
                sourceDigest: null,
              },
            },
          });
        }
        return route.fulfill({ json: page_([]) });
      },
    );
    await page.route(
      (url) =>
        url.pathname ===
          "/v1/workflows/00000000-0000-4000-8000-000000000051/versions",
      (route) => {
        state.proposals = [proposal({
          workflowId: "00000000-0000-4000-8000-000000000050",
          targetManaged: true,
          targetCopyWorkflowId: "00000000-0000-4000-8000-000000000051",
          stepChanges,
        })];
        return route.fulfill({
          status: 201,
          json: {
            id: "00000000-0000-4000-8000-000000000053",
            workflowId: "00000000-0000-4000-8000-000000000051",
            revision: 1,
            sourceYaml: "",
            normalizedSpec: { kind: "fixed", steps: proposedSteps.slice(0, 2) },
            originKind: "person",
            originProposalId: null,
            originConversationId: null,
            digest: "01".repeat(32),
            status: "draft",
            createdBy: principalId,
            createdAt: stamp(6),
            updatedAt: stamp(6),
            version: 1,
            starts: [],
          },
        });
      },
    );
    await page.route(
      (url) =>
        url.pathname === "/v1/workflows/00000000-0000-4000-8000-000000000051",
      (route) =>
        route.fulfill({
          json: {
            id: "00000000-0000-4000-8000-000000000051",
            slug: "release-train-copy",
            name: "Release train (copy)",
            description: "Ships a release.",
            activeVersionId: null,
            enabled: true,
            createdAt: stamp(6),
            updatedAt: stamp(6),
            version: 1,
            origin: {
              kind: "authored",
              catalogKey: null,
              catalogVersion: null,
              sourceWorkflowId: null,
              sourceVersionId: null,
              sourceDigest: null,
            },
          },
        }),
    );
    await open(page, state);
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText(
      "Bakery maintains “Release train”, so this change can’t be made to it.",
    );
    await expect(card(page)).toContainText(
      "1 change compared with the published version. The other 2 steps are the same.",
    );
    await expect(card(page)).not.toContainText("to the draft");
    await expect(accept(page)).toHaveCount(0);
    await expect(reject(page)).toHaveCount(0);
    await still(page, "proposal-managed");
    await card(page).getByRole("button", { name: "Make a copy" }).click();
    const dialog = page.getByRole("dialog", { name: "Make a copy" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Make a copy" }).click();
    await expect(dialog).toHaveCount(0);
    expect(copies).toHaveLength(1);
    await expect(card(page)).toContainText("already has a copy");
    await expect(card(page)).toContainText("Release train (copy)");
    await expect(card(page).getByRole("link", { name: "Open the copy" }))
      .toHaveAttribute(
        "href",
        "/library/workflows/00000000-0000-4000-8000-000000000051",
      );
    await still(page, "proposal-has-copy");
  });

  test("a member who cannot copy is told to ask an admin", async ({ page }) => {
    await openProposal(page, {
      change: {
        workflowId: "00000000-0000-4000-8000-000000000050",
        targetManaged: true,
        stepChanges: [{
          stepId: "review",
          change: "added",
          before: null,
          after: proposedSteps[2],
          previousStepId: "build",
        }],
      },
    });
    await expect(card(page)).toContainText(
      "Built-in workflows cannot be changed. An organization administrator can make a copy to edit.",
    );
    await expect(card(page)).toContainText(
      "1 change compared with the published version.",
    );
    await expect(card(page).getByRole("button", { name: "Make a copy" }))
      .toHaveCount(0);
    await expect(accept(page)).toHaveCount(0);
    await still(page, "proposal-member");
  });

  test("more than eight changes show eight, then all", async ({ page }) => {
    const added = Array.from({ length: 10 }, (_, index) => ({
      stepId: `extra${index}`,
      change: "added",
      before: null,
      after: {
        id: `extra${index}`,
        uses: "agent.work",
        name: `Extra step ${index + 1}`,
      },
      previousStepId: index === 0 ? "build" : `extra${index - 1}`,
    }));
    await openProposal(page, {
      change: {
        workflowId: "00000000-0000-4000-8000-000000000040",
        baseDraftVersion: 2,
        stepChanges: added,
      },
    });
    const list = card(page).getByRole("list", { name: "Proposed changes" });
    await expect(list.getByText("Extra step 8")).toBeVisible();
    await expect(list.getByText("Extra step 9")).toHaveCount(0);
    await card(page).getByRole("button", { name: "Show all 10 changes" })
      .click();
    await expect(list.getByText("Extra step 10")).toBeVisible();
    await expect(
      card(page).getByRole("button", { name: "Show all 10 changes" }),
    ).toHaveCount(0);
  });

  test("a long proposal shows eight steps first, then all", async ({ page }) => {
    const many = Array.from({ length: 11 }, (_, index) => ({
      id: `step${index}`,
      uses: "agent.work",
      name: `Step number ${index + 1}`,
    }));
    await openProposal(page, { change: { definition: { steps: many } } });
    await expect(card(page).getByText("Step number 8")).toBeVisible();
    await expect(card(page).getByText("Step number 9")).toHaveCount(0);
    await card(page).getByRole("button", { name: "Show all 11 steps" }).click();
    await expect(card(page).getByText("Step number 11")).toBeVisible();
  });

  test("accepting sends the version and one key, then the card shows who and where to go", async ({ page }) => {
    const state = await openProposal(page);
    await accept(page).click();
    await expect(card(page)).toContainText("Accepted by Alex Builder");
    await expect(card(page)).toContainText(
      "Saved as a draft. Nothing ran and nothing was published.",
    );
    await expect(
      card(page).getByRole("heading", {
        name: "Proposed workflow: Release checklist",
      }),
    ).toBeVisible();
    await expect(card(page)).not.toContainText("Accepting replaces");
    await expect(
      card(page).getByRole("link", { name: "Open in the editor" }),
    ).toHaveAttribute(
      "href",
      "/library/workflows/00000000-0000-4000-8000-000000000040/edit",
    );
    expect(state.proposalDecisions).toHaveLength(1);
    expect(state.proposalDecisions[0]).toMatchObject({
      id: proposalId,
      ifMatch: '"v1"',
      body: { decision: "accept" },
    });
    expect(state.proposalDecisions[0].key).toBeTruthy();
    await expect(accept(page)).toHaveCount(0);
    await still(page, "proposal-accepted");
  });

  test("rejecting saves nothing and can show what was proposed", async ({ page }) => {
    const state = await openProposal(page);
    await reject(page).click();
    await expect(card(page)).toContainText("Rejected by Alex Builder");
    await expect(card(page)).toContainText("Nothing was saved.");
    expect(state.proposalDecisions[0].body).toEqual({ decision: "reject" });
    await expect(card(page).getByText("Build the change")).toHaveCount(0);
    await card(page).getByRole("button", { name: "Show what was proposed" })
      .click();
    await expect(card(page).getByText("Build the change")).toBeVisible();
    await still(page, "proposal-rejected");
  });

  test("a proposal made for a published draft no longer applies", async ({ page }) => {
    await openProposal(page, { change: { state: "superseded" } });
    await expect(card(page)).toContainText("No longer applies");
    await expect(card(page)).toContainText(
      "This was made for a draft that has since been published",
    );
    await expect(accept(page)).toHaveCount(0);
    await expect(reject(page)).toHaveCount(0);
    await expect(card(page).getByRole("list", { name: "Proposed steps" }))
      .toHaveCount(0);
    await still(page, "proposal-superseded");
  });

  test("a draft edited after the proposal says it cannot be applied and keeps the buttons", async ({ page }) => {
    const state = await openProposal(page);
    state.proposalReply = (route) =>
      route.fulfill({
        status: 412,
        contentType: "application/problem+json",
        json: problem(412, "PRECONDITION_FAILED"),
      });
    await accept(page).click();
    await expect(card(page).getByRole("status")).toContainText(
      "The draft was edited after Bakery proposed this, so it cannot be applied.",
    );
    await expect(accept(page)).toBeEnabled();
    await still(page, "proposal-stale");
  });

  test("a decision someone else made first is said and the card shows their choice", async ({ page }) => {
    const state = await openProposal(page);
    state.proposalReply = (route) => {
      state.proposals = [proposal({
        state: "rejected",
        decidedBy: otherPrincipalId,
        decidedByName: "Dana Teammate",
        decidedAt: stamp(8),
        version: 2,
      })];
      return route.fulfill({
        status: 409,
        contentType: "application/problem+json",
        json: problem(409, "CONFLICT"),
      });
    };
    await accept(page).click();
    await expect(card(page)).toContainText("Rejected by Dana Teammate");
    await expect(card(page).getByRole("status")).toContainText(
      "Someone decided this first.",
    );
  });

  test("a reader who may not manage workflows sees the proposal and no buttons", async ({ page }) => {
    await openProposal(page, { canManageWorkflows: false });
    await expect(card(page)).toContainText(
      "You are not allowed to accept this. Someone who can edit workflows can.",
    );
    await expect(accept(page)).toHaveCount(0);
    await expect(reject(page)).toHaveCount(0);
    await still(page, "proposal-forbidden");
  });

  test("a refusal at the server says the same and sends nothing twice", async ({ page }) => {
    const state = await openProposal(page);
    state.proposalReply = (route) =>
      route.fulfill({
        status: 403,
        contentType: "application/problem+json",
        json: problem(403, "AUTH_FORBIDDEN"),
      });
    await accept(page).click();
    await expect(card(page).getByRole("status")).toContainText(
      "You are not allowed to accept this.",
    );
    expect(state.proposalDecisions).toHaveLength(1);
  });

  test("an unclear answer keeps the buttons locked and Try again reuses the key", async ({ page }) => {
    const state = await openProposal(page);
    state.proposalReply = (route, attempt) => {
      if (attempt === 1) {
        return route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: problem(503, "UNAVAILABLE", true),
        });
      }
      const decided = proposal({
        state: "accepted",
        decidedBy: otherPrincipalId,
        decidedByName: "Alex Builder",
        decidedAt: stamp(9),
        workflowId: "00000000-0000-4000-8000-000000000040",
        version: 2,
      });
      state.proposals = [decided];
      return route.fulfill({ json: decided });
    };
    await accept(page).click();
    await expect(card(page).getByRole("status")).toContainText(
      "We could not tell whether this was saved.",
    );
    await expect(accept(page)).toBeDisabled();
    await still(page, "proposal-unknown");
    await card(page).getByRole("button", { name: "Try again" }).click();
    await expect(card(page)).toContainText("Accepted by Alex Builder");
    expect(state.proposalDecisions).toHaveLength(2);
    expect(state.proposalDecisions[1].key).toBe(state.proposalDecisions[0].key);
  });

  test("steps that need setup are said before accepting", async ({ page }) => {
    await openProposal(page, {
      proposalChecks: [{
        path: "/steps/1/input",
        code: "input_field_missing",
        message: "A required input is missing.",
      }],
    });
    await expect(card(page)).toContainText(
      "1 thing needs setup before it can be published.",
    );
    await expect(card(page)).toContainText(
      "You can fix it in the editor after accepting.",
    );
    await expect(accept(page)).toBeEnabled();
  });

  test("offline disables both buttons and says why", async ({ page, context }) => {
    await openProposal(page);
    await context.setOffline(true);
    await page.evaluate(() => globalThis.dispatchEvent(new Event("offline")));
    await expect(accept(page)).toBeDisabled();
    await expect(reject(page)).toBeDisabled();
    await context.setOffline(false);
    await page.evaluate(() => globalThis.dispatchEvent(new Event("online")));
    await expect(accept(page)).toBeEnabled();
  });

  test("a proposal list that fails to load can be loaded again", async ({ page }) => {
    const state = world({ proposalsStatus: 500 });
    await open(page, state);
    await showPlan(page);
    await expect(page.getByText("This proposal could not be loaded."))
      .toBeVisible();
    state.proposalsStatus = 200;
    state.proposals = [proposal()];
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(card(page)).toBeVisible();
  });

  test("a proposal poll that times out keeps the shown proposal and no error", async ({ page }) => {
    await page.clock.install();
    await openProposal(page);
    let timeouts = 0;
    await page.route(
      `**/v1/conversations/${conversationId}/workflow-definition-proposals*`,
      (route) => {
        timeouts += 1;
        return route.fulfill({
          status: 504,
          contentType: "application/problem+json",
          json: problem(504, "DEPENDENCY_TIMEOUT", true),
        });
      },
    );
    await expect.poll(async () => {
      await page.clock.runFor(2_000);
      return timeouts;
    }).toBeGreaterThan(0);
    await page.clock.runFor(1_000);
    await expect(card(page)).toBeVisible();
    await expect(page.getByText("This proposal could not be loaded."))
      .toHaveCount(0);
    await expect(page.locator('[data-ui-region="proposals-error"]'))
      .toHaveCount(0);
  });

  test("a conversation with no proposals shows no card", async ({ page }) => {
    await open(page);
    await expect(page.locator("[data-proposal-id]")).toHaveCount(0);
  });

  test("on a phone the card fits and its buttons stack at full width", async ({ page }) => {
    test.skip(
      (page.viewportSize()?.width ?? 1280) >= 744,
      "phone layout only",
    );
    await openProposal(page);
    const frame = (await card(page).boundingBox())!;
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    const first = (await accept(page).boundingBox())!;
    const second = (await reject(page).boundingBox())!;
    expect(Math.abs(first.width - second.width)).toBeLessThan(2);
    expect(second.y).toBeGreaterThan(first.y);
    await still(page, "proposal-phone");
  });
});

const contentTask = {
  ...baseTask,
  title: "Write the release note",
  description: "Two paragraphs about upload retry for operators.",
  taskType: "content",
  repositoryId: null,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  approvalPolicy: { plan: "automatic" },
};

const contentUuid = (n: number) =>
  `00000000-0000-4000-8000-0000000007${String(n).padStart(2, "0")}`;

const contentPieces = [
  {
    key: "revise",
    type: "other",
    name: "freeform-5f0c2a1e-7b3d-4e8f-9a6b-2c4d6e8f0a13-1.md",
    text: "Operators do nothing: an upload picks up from the last saved byte.",
    n: 4,
  },
  {
    key: "review",
    type: "other",
    name: "freeform-5f0c2a1e-7b3d-4e8f-9a6b-2c4d6e8f0a12-1.md",
    text: "Review notes: say who has to act.",
    n: 3,
  },
  {
    key: "draft",
    type: "other",
    name: "freeform-5f0c2a1e-7b3d-4e8f-9a6b-2c4d6e8f0a11-1.md",
    text: "Upload retry now resumes where it stopped.",
    n: 2,
  },
  {
    key: "brief",
    type: "plan",
    name: "task-brief.md",
    text: "Brief: two paragraphs for operators.",
    n: 1,
  },
];

const textOf = (key: string) =>
  contentPieces.find((piece) => piece.key === key)!.text;
const DRAFT_TEXT = textOf("draft");
const REVIEW_TEXT = textOf("review");
const BRIEF_TEXT = textOf("brief");
const REVISED_TEXT = textOf("revise");
let videoReadHeld: Promise<void> = Promise.resolve();

const stepStream = (runStepId: string) => ({
  streamId: contentUuid(80),
  organizationId,
  applicationId: baseTask.applicationId,
  repositoryId: baseTask.repositoryId,
  jobId: contentUuid(81),
  taskId,
  runStepId,
  conversationId: baseTask.conversationId,
  logicalActor: "native:harness.draft",
  highwater: "0",
  closed: false,
  capture: "capturing",
  reason: null,
  archive: "pending",
  archiveFailure: null,
  archivedAt: null,
  historyExpiresAt: null,
  segments: [],
  producers: [{
    writerGeneration: "1",
    attemptId: contentUuid(82),
    attemptNo: 1,
  }],
  createdAt: baseTask.createdAt,
});

const stepOutputBatch = (requestId: string) => ({
  type: "output.batch",
  requestId,
  streamId: contentUuid(80),
  batch: {
    sessionId: contentUuid(80),
    writerGeneration: "1",
    batchId: contentUuid(83),
    sequence: "1",
    parts: [{
      itemId: contentUuid(84),
      channel: "stdout",
      text: "Reading the brief",
    }],
    capture: "capturing",
    reason: null,
    digest: "a".repeat(64),
  },
});

async function openContentRun(
  page: Page,
  reached: readonly (
    readonly [key: string, status: string, error?: unknown]
  )[],
  overrides: Partial<World> = {},
  video:
    | Record<string, unknown>
    | null
    | ((route: Route) => Promise<void> | void) = null,
  runStatus: "running" | "failed" = "running",
) {
  const state = world({
    task: { ...contentTask, status: "active", currentRunId: runId },
    revisions: [],
    approvals: [],
    questions: [],
    ...overrides,
  });
  await mockWorld(page, state);
  const steps = reached.map(([key, status, error], index) => ({
    ...stepFixture,
    id: contentUuid(10 + index),
    stepKey: key,
    iteration: 0,
    status,
    output: status === "completed" ? {} : null,
    finishedAt: status === "completed" || status === "failed"
      ? stepFixture.finishedAt
      : null,
    ...(error === undefined ? {} : { error }),
  }));
  const pieces = contentPieces.filter((piece) =>
    steps.some((step) =>
      step.stepKey === piece.key && step.status === "completed"
    )
  );
  const artifactOf = (piece: typeof contentPieces[number]) => ({
    ...notesArtifact,
    id: contentUuid(20 + piece.n),
    artifactType: piece.type,
    name: piece.name,
    currentVersionId: contentUuid(30 + piece.n),
  });
  const digestOf = (text: string) =>
    createHash("sha256").update(text).digest("hex");
  const versionOf = (piece: typeof contentPieces[number]) => ({
    ...versionFixture(
      artifactOf(piece),
      contentUuid(30 + piece.n),
      1,
      "text/markdown",
      Buffer.byteLength(piece.text),
    ),
    runStepId: steps.find((step) => step.stepKey === piece.key)!.id,
    sha256: digestOf(piece.text),
  });
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: runFixture(runStatus) }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: page_(steps) }),
  );
  await page.route(
    "**/v1/artifacts?*",
    (route) => route.fulfill({ json: page_(pieces.map(artifactOf)) }),
  );
  await page.route("**/v1/output-streams?*", (route) => {
    const asked = new URL(route.request().url()).searchParams.get("runStepId");
    const items = state.outputless
      ? []
      : steps.filter((step) => step.id === asked).map((step) =>
        stepStream(step.id)
      );
    return route.fulfill({
      json: { items, nextCursor: null, encodedBytes: 32 },
    });
  });
  await page.route(
    `**/v1/jobs/${contentUuid(81)}/attempts?*`,
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.routeWebSocket("**/v1/events?*", (socket) => {
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.type !== "output.subscribe") return;
      socket.send(JSON.stringify(stepOutputBatch(frame.requestId)));
    });
  });
  await page.route(
    `**/v1/runs/${runId}/requests/mine`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
  await page.route(
    `**/v1/runs/${runId}/media`,
    async (route) => {
      await videoReadHeld;
      if (typeof video === "function") return video(route);
      return video === null
        ? route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          json: problem(
            409,
            "STATE_CONFLICT",
            false,
            "run_has_no_media_stages",
          ),
        })
        : route.fulfill({ json: video });
    },
  );
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("running")]) }),
  );
  for (
    const empty of [
      "**/v1/pull-requests?*",
      "**/v1/merge-attempts?*",
      `**/v1/runs/${runId}/checks*`,
      `**/v1/runs/${runId}/reviews*`,
      `**/v1/runs/${runId}/delivery-decisions*`,
      `**/v1/runs/${runId}/route-continuations`,
    ]
  ) await page.route(empty, (route) => route.fulfill({ json: page_([]) }));
  for (const piece of pieces) {
    await page.route(
      `**/v1/artifacts/${artifactOf(piece).id}/versions*`,
      (route) => route.fulfill({ json: page_([versionOf(piece)]) }),
    );
    await page.route(
      `**/v1/artifact-versions/${contentUuid(30 + piece.n)}/content*`,
      (route) =>
        route.fulfill({
          status: 200,
          headers: {
            "content-type": "text/markdown",
            "content-length": String(Buffer.byteLength(piece.text)),
            etag: `"${digestOf(piece.text)}"`,
          },
          body: piece.text,
        }),
    );
    await page.route(
      `**/v1/artifact-versions/${contentUuid(30 + piece.n)}/extract*`,
      (route) =>
        route.fulfill({
          json: {
            versionId: contentUuid(30 + piece.n),
            sha256: digestOf(piece.text),
            mediaType: "text/markdown",
            startByte: 0,
            endByteExclusive: Buffer.byteLength(piece.text),
            text: piece.text,
            hasMore: false,
          },
        }),
    );
  }
  await firstRender(
    () => page.goto(`/tasks/${taskId}`),
    (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
  );
  return state;
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1280) < 744;

async function frame(page: Page, name: string) {
  if (!isPhone(page)) await page.setViewportSize({ width: 1440, height: 900 });
  await windowStill(page, name);
}

const stageStrip = (page: Page) =>
  page.locator('[data-ui-region="stage-strip"]');

async function expectContentStage(
  page: Page,
  number: number,
  name: string,
  wait: "Automatic" | "Human approval" | "Waiting for approval",
) {
  if (isPhone(page)) {
    await expect(stageStrip(page)).toContainText(`${name} · ${wait}`);
  } else {
    await expect(stageStrip(page)).toContainText(
      `${number} · ${name} · Current stage`,
    );
  }
}

test.describe("a written content task", () => {
  test("a start with an empty brief says what is missing, once", async ({ page }) => {
    await mockWorld(
      page,
      world({
        canWrite: true,
        task: { ...contentTask, description: "" },
        revisions: [],
        approvals: [],
        questions: [],
      }),
    );
    await page.route("**/v1/workflow-presets*", (route) =>
      route.fulfill({
        json: page_([presetRead({
          id: "content-factory",
          revision: 2,
          digest: "a".repeat(64),
          nameKey: "workflowPresets.contentFactory.name",
          steps: [{ id: "draft", uses: "agent.work" }],
          acceptsTarget: false,
          defaultBudgetLimitUsd: "5.00",
          availability: {
            minimumBudgetLimitUsd: null,
            status: "ready",
            reasons: [],
          },
        })]),
      }));
    await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      return route.fulfill({
        status: 422,
        contentType: "application/problem+json",
        json: {
          ...problem(422, "UNPROCESSABLE"),
          issues: [{
            path: ["inputs", "brief"],
            code: "brief_required",
            message: "brief required",
          }],
        },
      });
    });
    await firstRender(
      () => page.goto(`/tasks/${taskId}`),
      (timeout) => expect(conversation(page)).toBeVisible({ timeout }),
    );
    const region = page.locator('[data-ui-region="start-run"]');
    await region.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Written content",
    });
    await region.getByRole("button", { name: "Start agent", exact: true })
      .click();
    const missing = region.getByText(
      "Describe what to write. Use Edit title and brief, then start the run.",
    );
    await expect(missing).toBeVisible();
    await expect(
      region.locator('[data-slot="alert"], [data-ui-component="inlineNotice"]'),
    ).toHaveCount(1);
    await expect(region).not.toContainText("The run could not be started");
    await expect(region).not.toContainText("The server did not admit the run");
    await still(page, "content-start-run-empty-brief");
    await editBrief(page).click();
    await brief(page).getByLabel("Brief").fill("Two paragraphs for operators.");
    await saveBrief(page).click();
    await expect(missing).toHaveCount(0);
  });

  test("shows Draft, Review, Approve and Publish, with no plan", async ({ page }) => {
    await open(
      page,
      world({
        task: { ...contentTask },
        messages: [],
        revisions: [],
        approvals: [],
        questions: [],
      }),
    );
    await expect(conversation(page)).toContainText(
      "No messages yet. Say what you want changed, or ask the agent about the draft.",
    );
    const strip = stageStrip(page);
    await expectContentStage(page, 1, "Draft", "Automatic");
    if (!isPhone(page)) {
      await expect(strip.locator("li")).toHaveCount(4);
      await expect(strip.locator("li").nth(1)).toContainText("2 · Review");
      await expect(strip.locator("li").nth(2)).toContainText("3 · Approve");
      await expect(strip.locator("li").nth(2)).toContainText("Human approval");
      await expect(strip.locator("li").nth(3)).toContainText("4 · Publish");
      await expect(strip.locator("li").nth(3)).toContainText("Automatic");
    }
    for (const gone of ["Discuss", "Plan", "Implement", "Planning only"]) {
      await expect(strip).not.toContainText(gone);
    }
    await expect(conversation(page)).toContainText(contentTask.description);
    await expect(planCard(page)).toHaveCount(0);
    await expect(
      page.getByRole("menuitemcheckbox", { name: "Planning only" }),
    ).toHaveCount(0);
    await still(page, "content-task-draft");
  });

  test("names each task artifact by its step and keeps transcripts out (#442)", async ({ page }) => {
    await openContentRun(page, [
      ["brief", "completed"],
      ["draft", "completed"],
      ["review", "completed"],
      ["revise", "completed"],
      ["approve", "completed"],
      ["publish", "completed"],
    ]);
    const session = "5f0c2a1e-7b3d-4e8f-9a6b-2c4d6e8f0a99";
    const minute = (n: number) =>
      `2026-12-05T10:${String(n).padStart(2, "0")}:00.000Z`;
    const listed = [
      ["Write the release note.md", "other", 6, contentUuid(14), {
        publishedFromVersionId: contentUuid(34),
      }],
      [`output-transcript/${session}/manifest`, "log", 5, contentUuid(14), {}],
      [
        `output-transcript/${session}/segment/000001`,
        "log",
        5,
        contentUuid(14),
        {},
      ],
      [contentPieces[0].name, "other", 4, contentUuid(13), {}],
      [contentPieces[1].name, "other", 3, contentUuid(12), {}],
      [contentPieces[2].name, "other", 2, contentUuid(11), {}],
      [`task-brief-${session}-1.json`, "plan", 1, contentUuid(10), {}],
    ] as const;
    const artifacts = listed.map(([name, type, at], index) => ({
      ...notesArtifact,
      id: contentUuid(60 + index),
      artifactType: type,
      name,
      currentVersionId: contentUuid(80 + index),
      createdAt: minute(at),
      updatedAt: minute(at),
    }));
    await page.route(
      "**/v1/artifacts?*",
      (route) => route.fulfill({ json: page_(artifacts) }),
    );
    for (const [index, artifact] of artifacts.entries()) {
      await page.route(
        `**/v1/artifacts/${artifact.id}/versions*`,
        (route) =>
          route.fulfill({
            json: page_([{
              ...versionFixture(
                artifact,
                artifact.currentVersionId,
                1,
                "text/markdown",
                40,
              ),
              runStepId: listed[index][3],
              metadata: listed[index][4],
            }]),
          }),
      );
    }
    await page.reload();
    const files = await openPanelTab(page, "Artifacts");
    const cards = files.getByRole("listitem");
    await expect(cards).toHaveCount(5);
    for (
      const label of [
        "Task brief",
        "Draft 1",
        "Review",
        "Draft 2 (revised)",
        "Write the release note.md",
      ]
    ) {
      await expect(cards.filter({ hasText: label }).first()).toBeVisible();
    }
    await expect(
      cards.filter({ hasText: "Write the release note.md" }).first()
        .getByText("Published", { exact: true }),
    ).toBeVisible();
    await expect(files).not.toContainText(
      /freeform-|task-brief-|output-transcript|[0-9a-f]{8}-[0-9a-f]{4}-/,
    );
  });

  test("marks Review while the reviewer works and shows the draft", async ({ page }) => {
    await openContentRun(page, [
      ["brief", "completed"],
      ["draft", "completed"],
      ["review", "running"],
    ]);
    await expectContentStage(page, 2, "Review", "Automatic");
    await expect(page.getByText(DRAFT_TEXT).first()).toBeVisible();
    await expect(page.getByText(REVIEW_TEXT)).toHaveCount(0);
  });

  test("keeps Review current while the writer revises, with the first draft shown", async ({ page }) => {
    await openContentRun(page, [
      ["brief", "completed"],
      ["draft", "completed"],
      ["review", "completed"],
      ["revise", "running"],
    ]);
    await expectContentStage(page, 2, "Review", "Automatic");
    await expect(page.getByText(DRAFT_TEXT).first()).toBeVisible();
    await expect(page.getByText(REVIEW_TEXT)).toHaveCount(0);
    await expect(page.getByLabel("Artifact version").first()).toContainText(
      "Draft 1",
    );
  });

  test("asks for the draft's approval at Approve, beside the latest draft", async ({ page }) => {
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "completed"],
        ["review", "completed"],
        ["revise", "completed"],
        ["approve", "waiting"],
      ],
      {
        approvals: [
          approval(1, {
            prompt: "Approve the reviewed draft.",
            subjectType: "run_step",
            subjectId: runId,
            runId,
            scope: { stage: "step" },
            expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          }),
        ],
      },
    );
    await expectContentStage(page, 3, "Approve", "Waiting for approval");
    await expect(page.getByText(REVISED_TEXT).first()).toBeVisible();
    await expect(page.getByText(DRAFT_TEXT)).toHaveCount(0);
    await expect(page.getByText(REVIEW_TEXT)).toHaveCount(0);
    await expect(page.getByText(BRIEF_TEXT)).toHaveCount(0);
    const versions = page.getByLabel("Artifact version").first();
    await expect(versions.locator("option")).toHaveText([
      "Draft 2 (revised)",
      "Draft 1",
    ]);
    const draftPane = page.getByRole("complementary", { name: "Artifact" });
    await expect(draftPane.getByText("Draft", { exact: true })).toBeVisible();
    await expect(draftPane.getByRole("heading")).toHaveCount(0);
    await expect(page.getByText(/freeform-/)).toHaveCount(0);
    await still(page, "content-task-revised-draft");
    await versions.selectOption({ label: "Draft 1" });
    await expect(page.getByText(DRAFT_TEXT).first()).toBeVisible();
    await expect(page.getByText(REVISED_TEXT)).toHaveCount(0);
    await still(page, "content-task-first-draft");
    await versions.selectOption({ label: "Draft 2 (revised)" });
    await expect(page.getByText(REVISED_TEXT).first()).toBeVisible();
    await expect(
      page.getByText(
        "The draft needs your approval before Bakery publishes it.",
      ),
    ).toBeVisible();
    const preview = page.locator('[data-ui-component="markdownPreview"]')
      .filter(
        { hasText: REVISED_TEXT },
      );
    await expect(preview).not.toHaveAttribute("data-clipped", "true");
    expect(
      await preview.evaluate((element) => getComputedStyle(element).maskImage),
    ).toBe("none");
    await expect(page.getByText(/\d KiB$/)).toHaveCount(0);
    await page.getByRole("button", { name: "Review the draft" }).focus();
    await still(page, "content-task-approve");
    await page.getByRole("button", { name: "Review the draft" }).click();
    const pane = page.locator('[data-ui-region="step-approval"]');
    await expect(pane).toBeVisible();
    await expect(pane).toHaveAttribute("aria-label", "Draft");
    await expect(pane).toContainText(
      /the request expires [A-Z][a-z]{2} \d{1,2}, \d{4}/,
    );
    await still(page, "content-task-approval");
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Reject the draft?" });
    await expect(dialog).toContainText(
      "This ends the run, and nothing is published. Your decision is recorded on the task.",
    );
    await still(page, "content-task-reject");
  });

  test("marks Publish once the approved draft is being published", async ({ page }) => {
    await openContentRun(page, [
      ["brief", "completed"],
      ["draft", "completed"],
      ["review", "completed"],
      ["revise", "completed"],
      ["approve", "completed"],
      ["publish", "running"],
    ]);
    await expectContentStage(page, 4, "Publish", "Automatic");
    await expect(page.getByText(REVISED_TEXT).first()).toBeVisible();
    await expect(page.getByText("What you were asked did not load."))
      .toHaveCount(0);
    await still(page, "content-task-publish");
  });

  test("says why nothing was published when the approver's role can't save documents", async ({ page }) => {
    const reason =
      "Nothing was published: Dana Reed's role can't save documents. Ask an administrator to let that role save documents, then start a new run.";
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "completed"],
        ["review", "completed"],
        ["revise", "completed"],
        ["approve", "completed"],
        ["publish", "failed", {
          code: "ARTIFACT_PUBLISH_APPROVER_CANNOT_SAVE",
          message: reason,
        }],
      ],
      {},
      null,
      "failed",
    );
    await expect(page.getByText(reason).first()).toBeVisible();
    await expect(page.getByText("Send a message with Ask agent to try again."))
      .toHaveCount(0);
    await still(page, "content-task-publish-refused");
  });

  test("a failed draft says once under the heading that Bakery couldn't tell why (#1020)", async ({ page }) => {
    const recorded = "fatal: could not read from remote repository";
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", {
          type: "about:blank",
          title: "The Claude Code harness could not complete the bounded task",
          status: 502,
          detail:
            `${recorded} api_retry_events=[{"attempt":1,"error":"overloaded"}]`,
          code: "GIT_PUSH_REJECTED",
          requestId: "00000000-0000-4000-8000-000000000442",
          retryable: false,
        }],
      ],
      { canWrite: true },
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]'))
      .toHaveText(UNEXPLAINED);
    await expect(page.getByText(UNEXPLAINED)).toHaveCount(1);
    await expect(
      page.locator('[data-slot="run-step-reason"]').filter({
        hasText: "couldn't tell why",
      }),
    ).toHaveCount(0);
    await expect(page.getByText(recorded)).toHaveCount(0);
    await expect(page.getByText("CLAUDE_HARNESS_EXIT_NONZERO")).toHaveCount(0);
    await expect(page.getByText("api_retry_events")).toHaveCount(0);
    await expect(
      page.getByText("Send a message with Ask agent to try again."),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toBeVisible();
    await still(page, "content-task-draft-failed");
    await openRunTool(page);
    await expect(rawOutput(page).getByText("Reading the brief")).toBeVisible();
    await expect(page.getByText(/Output unavailable/)).toHaveCount(0);
    await expect(page.getByText(recorded)).toHaveCount(0);
    await still(page, "content-task-draft-failed-output");
  });

  test("someone who can't start a run is only sent to Raw output (#1020)", async ({ page }) => {
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", { message: "fatal: boom" }],
      ],
      {},
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]')).toHaveText(
      "This step failed. Bakery couldn't tell why. Open the failed step below to see its last output.",
    );
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toHaveCount(0);
    await openRunTool(page);
    await expect(rawOutput(page)).toBeVisible();
    await expect(page.getByText("fatal: boom")).toHaveCount(0);
  });

  test("a failure with no recorded output still sends a member to the step (#1020)", async ({ page }) => {
    await openContentRun(
      page,
      [["brief", "completed"], ["draft", "failed", { message: "fatal: boom" }]],
      { canWrite: true, outputless: true },
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]')).toContainText(
      "This step failed. Bakery couldn't tell why. Open the",
    );
    await expect(page.getByText("Ask the task's owner")).toHaveCount(0);
    await expect(page.getByText("fatal: boom")).toHaveCount(0);
    await still(page, "content-task-failed-no-output");
  });

  test("a server step's reason reads in Bakery's words, once (#1020)", async ({ page }) => {
    const words =
      "This repository or environment has no deployment target set up.";
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", {
          code: "DELIVERY_TARGET_UNAVAILABLE",
          message: "recorded target text",
        }],
      ],
      { canWrite: true, outputless: true },
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]')).toHaveText(words);
    await expect(page.getByText(words)).toHaveCount(1);
    await expect(
      page.locator('[data-slot="run-step-reason"]').filter({ hasText: words }),
    ).toHaveCount(0);
    await expect(page.getByText("recorded target text")).toHaveCount(0);
    await still(page, "content-task-server-reason");
  });

  for (
    const [who, viewer, name] of [
      ["can't start runs", {}, "viewer"],
      [
        "starts runs but can't change workflows",
        { canWrite: true, canManageWorkflows: false },
        "developer",
      ],
    ] as const
  ) {
    test(`a setup failure sends someone who ${who} to a person who can (#1020)`, async ({ page }) => {
      await openContentRun(
        page,
        [
          ["brief", "completed"],
          ["draft", "failed", {
            code: "TAG_INPUT_INVALID",
            message: "recorded",
          }],
        ],
        { ...viewer, outputless: true },
        null,
        "failed",
      );
      await expect(page.locator('[data-placement="line"]')).toHaveText(
        "Bakery can't run this step as the workflow sets it up. Ask someone who can change workflows to look at it.",
      );
      await still(page, `content-task-setup-${name}`);
    });
  }

  test("a setup failure asks someone who can change workflows to change it (#1020)", async ({ page }) => {
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", { code: "TOOL_CALL_INPUT_INVALID" }],
      ],
      { canWrite: true, canManageWorkflows: true, outputless: true },
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]')).toHaveText(
      "Bakery can't run this step as the workflow sets it up. Change the workflow, then start a new run.",
    );
    await still(page, "content-task-setup-editor");
  });

  for (
    const [name, code, words] of [
      [
        "provider",
        "TOOL_CALL_PROVIDER_FAILED_RATE_LIMITED",
        "The service didn't finish the request.",
      ],
      [
        "credential",
        "TOOL_CALL_MCP_CREDENTIAL_REVOKED",
        "The connection's credential was revoked, so the call wasn't sent.",
      ],
      [
        "timeout",
        "ENGINE_STEP_TIMED_OUT",
        "The step didn't finish within its time limit.",
      ],
      [
        "expired",
        "APPROVAL_EXPIRED",
        "Nobody answered the sign-off in time, so the run stopped.",
      ],
      [
        "input",
        "STEP_INPUT_UNAVAILABLE",
        "A file this step needs wasn't available.",
      ],
      [
        "deployment",
        "DELIVERY_DEPLOY_NOT_KNOWN",
        "The deployment target has no record of this deployment.",
      ],
      [
        "version",
        "PUBLISH_ARTIFACT_NOT_CURRENT",
        "That file version was withdrawn or hasn't passed its checks, so nothing was published.",
      ],
      [
        "tag",
        "TAG_REFUSED",
        "Bakery couldn't tag anyone for this step.",
      ],
      [
        "pullRequestGate",
        "PUBLICATION_GATE_REFUSED",
        "The final check doesn't approve these commits, so no pull request was opened.",
      ],
      [
        "pullRequestDescription",
        "PULL_REQUEST_DESCRIPTION_REFUSED",
        "Bakery couldn't use the pull request description, so no pull request was opened.",
      ],
      [
        "pullRequestBody",
        "PULL_REQUEST_BODY_MISMATCH",
        "The pull request was opened, but its description on GitHub doesn't match what Bakery wrote, so the run didn't count it as delivered.",
      ],
      [
        "inputs",
        "CLAUDE_HARNESS_CONTEXT_UNREADABLE",
        "Bakery couldn't read this step's input files, so nothing ran.",
      ],
    ] as const
  ) {
    test(`a failure Bakery words reads as its own sentence: ${name} (#1020)`, async ({ page }) => {
      await openContentRun(
        page,
        [
          ["brief", "completed"],
          ["draft", "failed", { code, message: "recorded text" }],
        ],
        { canWrite: true, outputless: true },
        null,
        "failed",
      );
      await expect(page.locator('[data-placement="line"]')).toHaveText(words);
      await expect(page.getByText(words)).toHaveCount(1);
      await expect(page.getByText("recorded text")).toHaveCount(0);
      await still(page, `content-task-reason-${name}`);
    });
  }

  test("a quota failure says so once, also with Raw output open (#1020)", async ({ page }) => {
    const quota =
      "The account's usage limit is reached. Wait, or choose another agent for this repository, then start a new run.";
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", { code: "quota_exceeded", message: "recorded" }],
      ],
      { canWrite: true, outputless: true },
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]')).toHaveText(quota);
    await openRunTool(page);
    await expect(page.getByText("No output stream recorded for this step."))
      .toBeVisible();
    await expect(page.getByText(quota)).toHaveCount(1);
    await still(page, "content-task-quota-once");
  });

  test("a quota failure with a reset time says when it resets", async ({ page }) => {
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", {
          code: "quota_exceeded",
          detail:
            "The Codex provider reported exhausted quota or rate limit. resets_at=1798545600",
        }],
      ],
      { canWrite: true, outputless: true },
      null,
      "failed",
    );
    await expect(page.locator('[data-placement="line"]')).toHaveText(
      /^The account's usage limit is reached\. It resets .*2026.*\. Wait, or choose another agent for this repository, then start a new run\.$/,
    );
    await expect(page.getByText("resets_at")).toHaveCount(0);
    await still(page, "content-task-quota-reset");
  });

  test("Start a new run on a failed content run starts one with the Start run action (#442)", async ({ page }) => {
    const state = await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "failed", {
          type: "about:blank",
          title: "The Claude Code harness could not complete the bounded task",
          status: 502,
          detail: "claude exited with code 1.",
          code: "CLAUDE_HARNESS_EXIT_NONZERO",
          requestId: "00000000-0000-4000-8000-000000000443",
          retryable: false,
        }],
      ],
      { canWrite: true },
      null,
      "failed",
    );
    await page.route("**/v1/workflow-presets*", (route) =>
      route.fulfill({
        json: page_([presetRead({
          id: "content-factory",
          revision: 2,
          digest: "a".repeat(64),
          nameKey: "workflowPresets.contentFactory.name",
          steps: [{ id: "draft", uses: "agent.work" }],
          acceptsTarget: false,
          defaultBudgetLimitUsd: "5.00",
          availability: {
            minimumBudgetLimitUsd: null,
            status: "ready",
            reasons: [],
          },
        })]),
      }));
    const started: unknown[] = [];
    const nextRunId = contentUuid(99);
    await page.route(`**/v1/tasks/${taskId}/runs`, (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      started.push(route.request().postDataJSON());
      state.task = { ...state.task, currentRunId: nextRunId };
      return route.fulfill({
        status: 201,
        json: { ...runFixture("running"), id: nextRunId },
      });
    });
    const line = page.locator('[data-placement="line"]', {
      hasText: "This step failed while the agent stopped with an error.",
    });
    await expect(line).toBeVisible();
    await page.getByRole("button", { name: "Start a new run" }).click();
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Written content",
    });
    await page.getByRole("button", { name: "Start agent", exact: true })
      .click();
    await expect.poll(() => started.length).toBe(1);
    expect(started[0]).toMatchObject({
      presetId: "content-factory",
      executionMode: "cloud_only",
    });
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toHaveCount(0);
  });

  test("after Start a new run the earlier run's drafts keep their names (#442)", async ({ page }) => {
    const state = await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "completed"],
        ["review", "failed", {
          code: "CLAUDE_HARNESS_EXIT_NONZERO",
          detail: "claude exited with code 1.",
        }],
      ],
      { canWrite: true },
      null,
      "failed",
    );
    await page.route("**/v1/workflow-presets*", (route) =>
      route.fulfill({
        json: page_([presetRead({
          id: "content-factory",
          revision: 2,
          digest: "a".repeat(64),
          nameKey: "workflowPresets.contentFactory.name",
          steps: [{ id: "draft", uses: "agent.work" }],
          acceptsTarget: false,
          defaultBudgetLimitUsd: "5.00",
          availability: {
            minimumBudgetLimitUsd: null,
            status: "ready",
            reasons: [],
          },
        })]),
      }));
    const nextRunId = contentUuid(99);
    const nextRun = { ...runFixture("running"), id: nextRunId };
    let started = false;
    await page.route(
      (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
      (route) => {
        if (route.request().method() === "POST") {
          started = true;
          state.task = { ...state.task, currentRunId: nextRunId };
          return route.fulfill({ status: 201, json: nextRun });
        }
        return route.fulfill({
          json: page_(
            started ? [nextRun, runFixture("failed")] : [runFixture("failed")],
          ),
        });
      },
    );
    await page.route(
      `**/v1/runs/${nextRunId}`,
      (route) => route.fulfill({ json: nextRun }),
    );
    await page.route(
      `**/v1/runs/${nextRunId}/steps*`,
      (route) => route.fulfill({ json: page_([]) }),
    );
    await page.getByRole("button", { name: "Start a new run" }).click();
    await page.getByRole("combobox", { name: /^Workflow/ }).selectOption({
      label: "Written content",
    });
    await page.getByRole("button", { name: "Start agent", exact: true })
      .click();
    await expect.poll(() => started).toBe(true);
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toHaveCount(0);
    const files = await openPanelTab(page, "Artifacts");
    await expect(files.getByText("Draft 1", { exact: true }).first())
      .toBeVisible();
    await expect(page.getByText(/freeform-/)).toHaveCount(0);
  });

  test("a content run reads its media once and keeps the answer (#442)", async ({ page }) => {
    let mediaReads = 0;
    let targetReads = 0;
    await page.clock.install();
    await page.route(`**/v1/tasks/${contentTask.id}/target`, (route) => {
      targetReads += 1;
      return route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        json: problem(404, "RESOURCE_NOT_FOUND"),
      });
    });
    await openContentRun(
      page,
      [
        ["brief", "completed"],
        ["draft", "completed"],
        ["review", "running"],
      ],
      {},
      (route) => {
        mediaReads += 1;
        return route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          json: problem(
            409,
            "STATE_CONFLICT",
            false,
            "run_has_no_media_stages",
          ),
        });
      },
    );
    await expect(page.getByText(DRAFT_TEXT).first()).toBeVisible();
    await expect.poll(() => mediaReads).toBeGreaterThan(0);
    for (let turn = 0; turn < 3; turn += 1) {
      await page.evaluate(() => {
        globalThis.dispatchEvent(new Event("visibilitychange"));
        globalThis.dispatchEvent(new Event("focus"));
        globalThis.dispatchEvent(new Event("online"));
      });
      await page.clock.runFor(400);
    }
    await page.getByLabel("Artifact version").first().focus();
    await page.clock.runFor(16_000);
    await page.evaluate(() => {
      history.pushState(null, "", "/tasks");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.getByText(DRAFT_TEXT)).toHaveCount(0);
    await page.evaluate((taskPath) => {
      history.pushState(null, "", taskPath);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/tasks/${contentTask.id}`);
    await expect(page.getByText(DRAFT_TEXT).first()).toBeVisible();
    await page.clock.runFor(16_000);
    expect(mediaReads).toBe(1);
    expect(targetReads).toBeLessThanOrEqual(1);
  });

  for (
    const [code, reason] of [
      [
        "PUBLISH_APPROVER_INACTIVE",
        "Nothing was published: Dana Reed no longer has access. Start a new run, and have someone who can save documents approve it.",
      ],
      [
        "PUBLISH_APPROVER_CANNOT_SEE_TASK",
        "Nothing was published: Dana Reed can no longer see this task. Start a new run, and have someone who can save documents approve it.",
      ],
      [
        "PUBLISH_NOT_APPROVED_BY_PERSON",
        "Nothing was published: this run wasn't approved by a person. Start a new run, and have someone who can save documents approve it.",
      ],
    ] as const
  ) {
    test(`says why nothing was published for ${code}`, async ({ page }) => {
      await openContentRun(
        page,
        [
          ["brief", "completed"],
          ["draft", "completed"],
          ["review", "completed"],
          ["revise", "completed"],
          ["approve", "completed"],
          ["publish", "failed", { code, message: reason }],
        ],
        {},
        "failed",
      );
      await expect(page.getByText(reason).first()).toBeVisible();
      await expect(
        page.getByText("Send a message with Ask agent to try again."),
      ).toHaveCount(
        0,
      );
    });
  }
});

const videoTask = {
  ...contentTask,
  title: "Launch video",
  description: "A 30 second launch video for operators.",
};

const videoRead = (overrides: Record<string, unknown> = {}) => ({
  runId,
  capUsd: "20.000000",
  spentUsd: "3.100000",
  stages: [
    { key: "script", state: "done" },
    { key: "storyboard", state: "done" },
    { key: "scenes", state: "running" },
    { key: "cut", state: "waiting" },
    { key: "approve", state: "waiting" },
    { key: "publish", state: "waiting" },
  ],
  scenes: [
    {
      number: 1,
      shows: "Operator opens the dashboard",
      state: "ready",
      startedAt: stamp(10),
      reason: null,
      durationMs: 6000,
      costUsd: "0.400000",
    },
    {
      number: 2,
      shows: "Upload resumes after a drop",
      state: "rendering",
      startedAt: stamp(12),
      reason: null,
      durationMs: null,
      costUsd: "0.500000",
    },
    {
      number: 3,
      shows: "The retry badge turns green",
      state: "failed",
      startedAt: stamp(11),
      reason: "The provider rejected the prompt.",
      durationMs: null,
      costUsd: "0.400000",
    },
    {
      number: 4,
      shows: null,
      state: "waiting",
      startedAt: null,
      reason: null,
      durationMs: null,
      costUsd: null,
    },
  ],
  cuts: [],
  recutLimit: 3,
  stoppedAtCap: false,
  ...overrides,
});

const videoPanel = (page: Page) => page.getByRole("region", { name: "Video" });
const videoSpend = (page: Page) => page.locator("[data-video-spend]");

test.describe("a video task", () => {
  test("shows six stages, spend against the cap and each scene's state (#442)", async ({ page }) => {
    await openContentRun(page, [["brief", "completed"]], {
      task: { ...videoTask, status: "active", currentRunId: runId },
    }, videoRead());
    if (isPhone(page)) {
      await expect(stageStrip(page)).toContainText("Scenes · Automatic");
    } else {
      await expect(stageStrip(page)).toContainText(
        "3 · Scenes · Current stage",
      );
      for (const name of ["Script", "Storyboard", "Cut", "Publish"]) {
        await expect(stageStrip(page)).toContainText(name);
      }
    }
    const panel = videoPanel(page);
    await expect(videoSpend(page).getByText("Spent $3.10 of $20.00"))
      .toBeVisible();
    await expect(panel.getByText("1 of 4 scenes ready")).toBeVisible();
    const row = (n: number) => panel.locator(`[data-scene="${n}"]`);
    const tone = (n: number) =>
      row(n).locator('[data-ui-component="badge"]').getAttribute(
        "data-variant",
      );
    expect(await tone(1)).toBe("success");
    expect(await tone(2)).toBe("information");
    expect(await tone(3)).toBe("danger");
    expect(await tone(4)).toBe("neutral");
    await expect(row(1)).toContainText("Ready");
    await expect(row(1)).toContainText("0:06");
    await expect(row(2)).toContainText("Rendering");
    await expect(row(2)).toContainText("Started");
    await expect(row(3)).toContainText("Failed");
    await expect(row(3)).toContainText("The provider rejected the prompt.");
    await expect(row(4)).toContainText("Waiting");
    await expect(row(4)).toContainText("Not named yet");
    await expect(
      panel.getByText(
        "Clips render on the provider and can take a few minutes. This page updates by itself.",
      ),
    ).toBeVisible();
    await page.mouse.move(5, 5);
    await still(page, "task-video-scenes");
  });

  test("without spend limits the header shows what was spent and no cap", async ({ page }) => {
    await openContentRun(page, [["brief", "completed"]], {
      task: { ...videoTask, status: "active", currentRunId: runId },
      spendLimits: false,
    }, videoRead({ spentUsd: "17.000000" }));
    await expect(videoSpend(page)).toHaveText("Spent $17.00");
  });

  test("close to the cap the header warns, and says the run stopped only when the cap stopped it (#442)", async ({ page }) => {
    const stopped =
      "Stopped at the cost cap. Raise the budget, then start a new run.";
    const reread = async (read: Record<string, unknown>) => {
      await page.unroute(`**/v1/runs/${runId}/media`);
      await page.route(
        `**/v1/runs/${runId}/media`,
        (route) => route.fulfill({ json: read }),
      );
      await page.reload();
    };
    await openContentRun(page, [["brief", "completed"]], {
      task: { ...videoTask, status: "active", currentRunId: runId },
    }, videoRead({ spentUsd: "17.000000" }));
    await expect(
      videoSpend(page).getByText(
        "Close to the cap. The run stops if it reaches $20.00.",
      ),
    ).toBeVisible();
    await reread(videoRead({ spentUsd: "20.000000" }));
    await expect(videoSpend(page).getByText("Spent $20.00 of $20.00"))
      .toBeVisible();
    await expect(page.getByText(stopped)).toHaveCount(0);
    await reread(videoRead({ spentUsd: "20.000000", stoppedAtCap: true }));
    await expect(videoSpend(page).getByText(stopped)).toBeVisible();
  });

  test("the scenes fit the side pane as rows, with nothing cut off (#442)", async ({ page }) => {
    await openContentRun(
      page,
      [["brief", "completed"]],
      {
        task: { ...videoTask, status: "active", currentRunId: runId },
      },
      videoRead({
        scenes: videoRead().scenes.map((scene) => ({
          ...scene,
          shows: scene.shows === null
            ? null
            : "The operator opens the dashboard and the upload resumes after a dropped connection",
        })),
      }),
    );
    const panel = videoPanel(page);
    const row = panel.locator('[role="listitem"][data-scene="1"]');
    await expect(row).toContainText("Scene 1");
    await expect(row).toContainText("Ready");
    await expect(row).toContainText("The operator opens the dashboard");
    await expect(row).toContainText("0:06 · $0.40");
    await expect(panel.locator('[data-scene="2"]')).toContainText("$0.50");
    await expect(panel.locator("table")).toHaveCount(0);
    const overflow = await panel.evaluate((region) => {
      const edge = region.getBoundingClientRect().right;
      return [...region.querySelectorAll("*")].some((node) =>
        node.getBoundingClientRect().right > edge + 0.5
      ) || document.documentElement.scrollWidth > globalThis.innerWidth;
    });
    expect(overflow).toBe(false);
    await page.mouse.move(5, 5);
    await still(page, "task-video-scene-rows");
  });

  test("a scene row keeps its number, state, what it shows, clip and cost on one line where the pane is wide (#442)", async ({ page }) => {
    test.skip(isPhone(page), "the phone row wraps by design");
    await page.setViewportSize({ width: 1440, height: 900 });
    await openContentRun(
      page,
      [["brief", "completed"]],
      {
        task: { ...videoTask, status: "active", currentRunId: runId },
      },
      videoRead({
        scenes: videoRead().scenes.map((scene) =>
          scene.number === 1 ? { ...scene, shows: "The dashboard" } : scene
        ),
      }),
    );
    const row = videoPanel(page).locator('[role="listitem"][data-scene="1"]');
    const line = row.locator("[data-scene-line]");
    const label = line.locator('> [data-ui-component="inline"]').first();
    const badge = label.locator('[data-ui-component="badge"]');
    const shows = line.getByText("The dashboard");
    const facts = line.getByText("0:06 · $0.40");
    await expect(facts).toBeVisible();
    const middle = async (target: typeof line) => {
      const box = (await target.boundingBox())!;
      return box.y + box.height / 2;
    };
    const centers = [
      await middle(label),
      await middle(shows),
      await middle(facts),
    ];
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(8);
    const labelBox = (await label.boundingBox())!;
    const badgeBox = (await badge.boundingBox())!;
    expect(badgeBox.x).toBeLessThan(labelBox.x + 120);
  });

  test("a completed video run shows every stage done and no current stage (#442)", async ({ page }) => {
    const done = (key: string) => ({ key, state: "done" });
    await openContentRun(
      page,
      [["brief", "completed"]],
      {
        task: { ...videoTask, status: "completed", currentRunId: runId },
      },
      videoRead({
        stages: ["script", "storyboard", "scenes", "cut", "approve", "publish"]
          .map(done),
      }),
    );
    await expect(stageStrip(page).locator('[aria-current="step"]'))
      .toHaveCount(0);
    await expect(stageStrip(page)).not.toContainText("Current stage");
    if (isPhone(page)) {
      await expect(stageStrip(page)).toContainText("Every stage is done");
    } else {
      for (
        const [number, name] of [
          [1, "Script"],
          [2, "Storyboard"],
          [3, "Scenes"],
          [4, "Cut"],
          [5, "Approve"],
          [6, "Publish"],
        ] as const
      ) {
        await expect(stageStrip(page)).toContainText(
          `${number} · ${name} · Done`,
        );
      }
    }
  });

  test("a run stopped at the last re-cut says so after a reload and marks no stage current (#442)", async ({ page }) => {
    const done = (key: string) => ({ key, state: "done" });
    const cut = (number: number, digit: number) => ({
      number,
      artifactId: "00000000-0000-4000-8000-000000000791",
      artifactVersionId: `00000000-0000-4000-8000-00000000079${digit}`,
      publicationStatus: "refused",
      durationMs: 28_000,
      sizeBytes: 3_900_000,
      mediaType: "video/webm",
      createdAt: stamp(20 + number),
      decision: "request_changes",
      decidedBy: principalId,
      decidedAt: stamp(22 + number),
      decisionNote: "Still too long.",
    });
    await openContentRun(
      page,
      [["brief", "completed"], ["approve", "completed"]],
      { task: { ...videoTask, status: "active", currentRunId: runId } },
      videoRead({
        scenes: [],
        recutLimit: 1,
        cuts: [cut(2, 4), cut(1, 3)],
        stages: [
          done("script"),
          done("storyboard"),
          done("scenes"),
          done("cut"),
          done("approve"),
          { key: "publish", state: "skipped" },
        ],
      }),
    );
    await page.route(
      `**/v1/runs/${runId}`,
      (route) => route.fulfill({ json: runFixture("canceled") }),
    );
    await page.reload();
    await expect(
      page.getByText(
        "Changes asked for. That was the last re-cut, so the run stopped without publishing.",
      ),
    ).toBeVisible();
    await expect(page.getByText(/Send a message to say what to do next/))
      .toHaveCount(0);
    await expect(page.getByText("Changes requested", { exact: true }))
      .toHaveCount(0);
    await expect(stageStrip(page).locator('[aria-current="step"]'))
      .toHaveCount(0);
    await expect(stageStrip(page)).not.toContainText("Current stage");
    if (isPhone(page)) {
      await expect(stageStrip(page)).toContainText(
        "Stopped without publishing",
      );
    } else {
      await expect(stageStrip(page)).toContainText("5 · Approve");
      await expect(stageStrip(page)).not.toContainText("Done");
    }
  });

  test("after a failure, scenes that never started read Not started, named from the storyboard (#442)", async ({ page }) => {
    const done = (key: string) => ({ key, state: "done" });
    await openContentRun(
      page,
      [["brief", "completed"]],
      { task: { ...videoTask, status: "active", currentRunId: runId } },
      videoRead({
        stages: [
          done("script"),
          done("storyboard"),
          { key: "scenes", state: "failed" },
          { key: "cut", state: "skipped" },
          { key: "approve", state: "skipped" },
          { key: "publish", state: "skipped" },
        ],
        scenes: videoRead().scenes.map((scene) =>
          scene.number === 2
            ? { ...scene, state: "ready", durationMs: 7000 }
            : scene.number === 4
            ? { ...scene, shows: "The team sees the finished upload" }
            : scene
        ),
      }),
    );
    const row = videoPanel(page).locator('[data-scene="4"]');
    await expect(row).toContainText("Not started");
    await expect(row).toContainText("The team sees the finished upload");
    await expect(row).not.toContainText("Waiting");
    await page.mouse.move(5, 5);
    await still(page, "task-video-scenes-after-failure");
  });

  test("a re-cut shows the Cut stage while the approval is done (#442)", async ({ page }) => {
    const done = (key: string) => ({ key, state: "done" });
    await openContentRun(
      page,
      [["brief", "completed"]],
      {
        task: { ...videoTask, status: "active", currentRunId: runId },
      },
      videoRead({
        scenes: [],
        stages: [
          done("script"),
          done("storyboard"),
          done("scenes"),
          { key: "cut", state: "running" },
          done("approve"),
          { key: "publish", state: "waiting" },
        ],
      }),
    );
    if (isPhone(page)) {
      await expect(stageStrip(page)).toContainText("Cut");
    } else {
      await expect(stageStrip(page)).toContainText("4 · Cut · Current stage");
    }
  });

  test("shows no stages until the video read arrives, never Written content's (#442)", async ({ page }) => {
    const held = Promise.withResolvers<void>();
    videoReadHeld = held.promise;
    try {
      await openContentRun(page, [["brief", "completed"]], {
        task: { ...videoTask, status: "active", currentRunId: runId },
      }, videoRead());
      await expect(
        page.getByText("A 30 second launch video for operators.").first(),
      )
        .toBeVisible();
      await expect(stageStrip(page)).toHaveCount(0);
      held.resolve();
      await expect(stageStrip(page)).toContainText("Scenes");
      await expect(stageStrip(page)).not.toContainText("Draft");
    } finally {
      held.resolve();
      videoReadHeld = Promise.resolve();
    }
  });

  test("a failed video read is retried, then shows an error with Try again, never Written content's stages (#442)", async ({ page }) => {
    let reads = 0;
    let failing = true;
    await openContentRun(
      page,
      [["brief", "completed"]],
      { task: { ...videoTask, status: "active", currentRunId: runId } },
      (route) => {
        reads += 1;
        return failing
          ? route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            json: problem(500, "INTERNAL"),
          })
          : route.fulfill({ json: videoRead() });
      },
    );
    const panel = videoPanel(page);
    const notice = page.locator("[data-video-read-failed]");
    const failed = isPhone(page)
      ? notice.getByText("Couldn't load the video.", { exact: true })
      : panel.getByText("The video's progress couldn't be loaded.");
    await expect(failed).toBeVisible({ timeout: 15_000 });
    expect(reads).toBeGreaterThan(1);
    await expect(stageStrip(page)).toHaveCount(0);
    await expect(videoSpend(page)).toHaveCount(0);
    if (isPhone(page)) {
      await expect(panel).toHaveCount(0);
      const top = await notice.boundingBox();
      const heading = await page.locator("#task-run-heading").boundingBox();
      expect(top !== null && heading !== null && top.y < heading.y).toBe(true);
    } else {
      await expect(notice).toHaveCount(0);
    }
    await page.mouse.move(5, 5);
    await frame(page, "task-video-progress-failed");
    failing = false;
    await (isPhone(page) ? notice : panel).getByRole("button", {
      name: "Try again",
    }).click();
    await expect(failed).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await expect(panel.getByText("1 of 4 scenes ready")).toBeVisible();
    await expect(stageStrip(page)).toContainText("Scenes");
    await expect(stageStrip(page)).not.toContainText("Draft");
  });

  test("one dropped video read is retried and the video shows as normal (#442)", async ({ page }) => {
    let reads = 0;
    await openContentRun(
      page,
      [["brief", "completed"]],
      { task: { ...videoTask, status: "active", currentRunId: runId } },
      (route) => {
        reads += 1;
        return reads === 1
          ? route.abort("connectionreset")
          : route.fulfill({ json: videoRead() });
      },
    );
    await expect(videoPanel(page).getByText("1 of 4 scenes ready"))
      .toBeVisible();
    await expect(stageStrip(page)).toContainText("Scenes");
    await expect(
      videoPanel(page).getByText("The video's progress couldn't be loaded."),
    ).toHaveCount(0);
    expect(reads).toBeGreaterThan(1);
  });

  test("written content shows no video panel (#442)", async ({ page }) => {
    await openContentRun(page, [["brief", "completed"]]);
    await expect(videoPanel(page)).toHaveCount(0);
  });
});

const lastCutArtifactId = "00000000-0000-4000-8000-000000000781";

const videoCut = (
  number: number,
  decided: boolean,
  durationMs = 30_000,
) => ({
  number,
  artifactId: lastCutArtifactId,
  artifactVersionId: `00000000-0000-4000-8000-00000000078${number + 1}`,
  publicationStatus: "current",
  durationMs,
  sizeBytes: DEMO_WEBM.length,
  mediaType: "video/webm",
  createdAt: stamp(20 + number),
  decision: decided ? "request_changes" : null,
  decidedBy: decided ? principalId : null,
  decidedAt: decided ? stamp(21 + number) : null,
  decisionNote: decided ? "Shorter, please." : null,
});

async function openVideoApproval(
  page: Page,
  cuts: readonly ReturnType<typeof videoCut>[],
  probe: Record<string, unknown> | null = null,
  bytes: Buffer = DEMO_WEBM,
  reads: { cutVersionFails: boolean } = { cutVersionFails: false },
) {
  const shown = cuts[0]!.artifactVersionId;
  const cutDigest = createHash("sha256").update(bytes).digest("hex");
  const done = (key: string) => ({ key, state: "done" });
  await openContentRun(
    page,
    [["brief", "completed"], ["approve", "waiting"]],
    {
      task: { ...videoTask, status: "active", currentRunId: runId },
      approvals: [
        approval(1, {
          prompt: "Approve the cut before it is published.",
          subjectType: "run_step",
          subjectId: runId,
          runId,
          scope: { stage: "step" },
          expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        }),
      ],
    },
    videoRead({
      stages: [
        done("script"),
        done("storyboard"),
        done("scenes"),
        done("cut"),
        { key: "approve", state: "running" },
        { key: "publish", state: "waiting" },
      ],
      scenes: [],
      cuts,
    }),
  );
  await page.route(
    `**/v1/artifacts/${lastCutArtifactId}/versions*`,
    (route) =>
      reads.cutVersionFails
        ? route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          json: problem(500, "INTERNAL"),
        })
        : route.fulfill({
          json: page_([{
            ...versionFixture(
              { ...notesArtifact, id: lastCutArtifactId },
              shown,
              cuts[0]!.number,
              "video/webm",
              bytes.length,
            ),
            sha256: cutDigest,
          }]),
        }),
  );
  await page.route(
    `**/v1/artifact-versions/${shown}/probe`,
    (route) =>
      probe === null
        ? route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          json: problem(404, "RESOURCE_NOT_FOUND"),
        })
        : route.fulfill({ json: probe }),
  );
  await page.route(
    `**/v1/artifact-versions/${shown}/content*`,
    (route) =>
      route.fulfill({
        status: 200,
        headers: {
          "content-type": "video/webm",
          "content-length": String(bytes.length),
          etag: `"${cutDigest}"`,
        },
        body: bytes,
      }),
  );
  await page.getByRole("button", { name: "Review the video" }).click();
  return page.locator('[data-ui-region="step-approval"]');
}

test.describe("a video task's approval", () => {
  test("a new approval waits for its cut before Approve shows, with Making cut above the old cut (#442)", async ({ page }) => {
    const pane = await openVideoApproval(page, [videoCut(1, true)]);
    const making = pane.getByText("Making cut 2…");
    await expect(making).toBeVisible();
    await expect(pane.getByText("Approve the cut before it is published."))
      .toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Approve", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Request changes", exact: true }),
    ).toHaveCount(0);
    const notice = (await making.boundingBox())!;
    const cut = (await pane.locator('[data-video-cut="1"]').boundingBox())!;
    expect(notice.y).toBeLessThan(cut.y);
    await page.mouse.move(5, 5);
    await still(page, "task-video-new-approval-waits");
    await page.route(
      `**/v1/runs/${runId}/media`,
      (route) =>
        route.fulfill({
          json: videoRead({
            scenes: [],
            cuts: [videoCut(2, false), videoCut(1, true)],
          }),
        }),
    );
    await expect(pane.locator('[data-video-cut="2"]')).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Approve", exact: true }),
    ).toBeVisible();
    await expect(pane.getByText("Making cut 2…")).toHaveCount(0);
  });

  test("a cut that can't play says so, offers Download, and Approve sends nothing (#442)", async ({ page }) => {
    const decisions: string[] = [];
    page.on("request", (request) => {
      if (/\/v1\/approvals\/[^/]+\/decision/.test(request.url())) {
        decisions.push(request.method());
      }
    });
    const broken = Buffer.from("not a video at all, just text".repeat(4));
    const pane = await openVideoApproval(
      page,
      [videoCut(1, false)],
      null,
      broken,
    );
    await expect(pane.getByText("This video can't be played here."))
      .toBeVisible();
    await expect(pane.getByRole("button", { name: "Download" }))
      .toBeVisible();
    const approveButton = page.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    await expect(approveButton).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Request changes", exact: true }),
    ).toBeEnabled();
    await approveButton.click();
    await expect(
      page.getByText(
        "Approve needs a cut that plays. Ask for changes to get a new cut.",
      ),
    ).toBeVisible();
    expect(decisions).toEqual([]);
    await page.mouse.move(5, 5);
    await still(page, "task-video-unplayable-cut");
  });

  test("a cut that fails to load says so, keeps both actions, and Approve sends nothing until it loads (#442)", async ({ page }) => {
    const decisions: unknown[] = [];
    page.on("request", (request) => {
      if (/\/v1\/approvals\/[^/]+\/decision/.test(request.url())) {
        decisions.push(request.postDataJSON());
      }
    });
    const reads = { cutVersionFails: true };
    const pane = await openVideoApproval(
      page,
      [videoCut(1, false)],
      null,
      DEMO_WEBM,
      reads,
    );
    await expect(pane.getByText("This cut couldn't be loaded.")).toBeVisible();
    await expect(pane.getByText("Loading video…")).toHaveCount(0);
    const approveButton = page.getByRole("button", {
      name: "Approve",
      exact: true,
    });
    await expect(approveButton).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Request changes", exact: true }),
    ).toBeEnabled();
    await approveButton.click();
    const needsCut = page.getByText(
      "Approve needs the cut to load. Press Try again.",
    );
    await expect(needsCut).toBeVisible();
    expect(decisions).toEqual([]);
    await page.mouse.move(5, 5);
    await frame(page, "task-video-cut-load-failed");
    reads.cutVersionFails = false;
    await pane.getByRole("button", { name: "Try again" }).click();
    await expect(pane.locator("video")).toBeVisible();
    await expect(needsCut).toHaveCount(0);
    await approveButton.click();
    await expect.poll(() => decisions.length).toBe(1);
    expect(decisions[0]).toMatchObject({ decision: "approve" });
  });

  test("Request changes works while the cut has not loaded (#442)", async ({ page }) => {
    const decisions: unknown[] = [];
    page.on("request", (request) => {
      if (/\/v1\/approvals\/[^/]+\/decision/.test(request.url())) {
        decisions.push(request.postDataJSON());
      }
    });
    const pane = await openVideoApproval(
      page,
      [videoCut(1, false)],
      null,
      DEMO_WEBM,
      { cutVersionFails: true },
    );
    await expect(pane.getByText("This cut couldn't be loaded.")).toBeVisible();
    await page.getByRole("button", { name: "Request changes", exact: true })
      .click();
    const ask = page.getByRole("alertdialog", {
      name: "Ask for changes to the video?",
    });
    await ask.getByLabel("What to change").fill("Shorter, please.");
    await ask.getByRole("button", { name: "Ask for changes" }).click();
    await expect.poll(() => decisions.length).toBe(1);
    expect(decisions[0]).toMatchObject({
      decision: "request_changes",
      comment: "Shorter, please.",
    });
  });

  test("a re-cut that never arrives stops polling after 10 minutes and offers Check again (#442)", async ({ page }) => {
    let mediaReads = 0;
    page.on("request", (request) => {
      if (request.url().endsWith(`/v1/runs/${runId}/media`)) mediaReads += 1;
    });
    await page.clock.install();
    const pane = await openVideoApproval(page, [videoCut(1, true)]);
    await expect(pane.getByText("Making cut 2…")).toBeVisible();
    await expect.poll(() => mediaReads).toBeGreaterThan(1);
    await page.clock.fastForward(10 * 60_000 + 1000);
    const slow = pane.getByText(
      "Cut 2 is taking longer than usual. Check again in a few minutes.",
    );
    await expect(slow).toBeVisible();
    await expect(pane.getByText("Making cut 2…")).toHaveCount(0);
    await expect(page.locator('[data-placement="line"][data-recut-slow="2"]'))
      .toHaveText("Cut 2 is taking longer than usual");
    await expect(page.getByRole("button", { name: "Review the video" }))
      .toHaveCount(0);
    await expect(page.getByText("Waiting for you", { exact: true }))
      .toHaveCount(0);
    await expect(pane.getByRole("button", { name: "Check again" }))
      .toBeVisible();
    for (const name of ["Approve", "Request changes"]) {
      await expect(page.getByRole("button", { name, exact: true }))
        .toHaveCount(0);
    }
    await page.mouse.move(5, 5);
    await frame(page, "task-video-recut-slow");
    const settled = mediaReads;
    await page.clock.runFor(30_000);
    expect(mediaReads - settled).toBeLessThan(10);
    await expect(
      page.getByText("Check again in a few minutes.", { exact: true }),
    )
      .toHaveCount(0);
    await page.getByRole("link", { name: /Back to Tasks$/ }).first()
      .click();
    await expect(pane).toHaveCount(0);
    await page.goBack();
    await expect(pane).toHaveCount(0);
    const line = page.locator('[data-placement="line"][data-recut-slow="2"]');
    await expect(line).toBeVisible();
    await expect(
      page.getByText("Check again in a few minutes.", { exact: true }),
    )
      .toBeVisible();
    const checkAgain = page.getByRole("button", { name: "Check again" });
    await line.scrollIntoViewIfNeeded();
    await expect(line).toBeInViewport();
    const lineBox = await line.boundingBox();
    const hintBox = await page.getByText("Check again in a few minutes.", {
      exact: true,
    }).boundingBox();
    const checkBox = await checkAgain.boundingBox();
    expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(hintBox!.y);
    expect(hintBox!.y + hintBox!.height).toBeLessThanOrEqual(checkBox!.y);
    expect(
      await line.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + 2,
          box.y + box.height / 2,
        );
        return hit === element || element.contains(hit);
      }),
    ).toBe(true);
    await page.mouse.move(5, 5);
    await frame(page, "task-video-recut-slow-main");
    const beforeMain = mediaReads;
    await page.getByRole("button", { name: "Check again" }).click();
    await expect.poll(() => mediaReads).toBeGreaterThan(beforeMain);
    await expect(line).toBeVisible();
  });

  test("a re-cut that never arrives offers Check again in the pane (#442)", async ({ page }) => {
    let mediaReads = 0;
    page.on("request", (request) => {
      if (request.url().endsWith(`/v1/runs/${runId}/media`)) mediaReads += 1;
    });
    await page.clock.install();
    const pane = await openVideoApproval(page, [videoCut(1, true)]);
    await expect.poll(() => mediaReads).toBeGreaterThan(1);
    await page.clock.fastForward(10 * 60_000 + 1000);
    const slow = pane.getByText(
      "Cut 2 is taking longer than usual. Check again in a few minutes.",
    );
    await expect(slow).toBeVisible();
    const settled = mediaReads;
    await pane.getByRole("button", { name: "Check again" }).click();
    await expect(pane.getByText("Making cut 2…")).toBeVisible();
    await expect(slow).toHaveCount(0);
    await expect.poll(() => mediaReads).toBeGreaterThan(settled);
  });

  test("plays the latest cut above Approve and lists the earlier cut (#442)", async ({ page }) => {
    const videoArtifactId = "00000000-0000-4000-8000-000000000791";
    const cut2 = "00000000-0000-4000-8000-000000000792";
    const cut1 = "00000000-0000-4000-8000-000000000793";
    const cutDigest = createHash("sha256").update(DEMO_WEBM).digest("hex");
    const cut = (number: number, id: string) => ({
      number,
      artifactId: videoArtifactId,
      artifactVersionId: id,
      publicationStatus: "current",
      durationMs: number === 2 ? 30_000 : 28_000,
      sizeBytes: number === 2 ? 4_200_000 : 3_900_000,
      mediaType: "video/webm",
      createdAt: stamp(20 + number),
      decision: number === 1 ? "request_changes" : null,
      decidedBy: number === 1 ? principalId : null,
      decidedAt: number === 1 ? stamp(22) : null,
      decisionNote: number === 1 ? "Cut the second scene shorter." : null,
    });
    const done = (key: string) => ({ key, state: "done" });
    await openContentRun(
      page,
      [["brief", "completed"], ["approve", "waiting"]],
      {
        task: { ...videoTask, status: "active", currentRunId: runId },
        approvals: [
          approval(1, {
            prompt: "Approve the cut before it is published.",
            subjectType: "run_step",
            subjectId: runId,
            runId,
            scope: { stage: "step" },
            expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          }),
        ],
      },
      videoRead({
        spentUsd: "6.400000",
        stages: [
          done("script"),
          done("storyboard"),
          done("scenes"),
          done("cut"),
          { key: "approve", state: "running" },
          { key: "publish", state: "waiting" },
        ],
        scenes: [],
        cuts: [cut(2, cut2), cut(1, cut1)],
      }),
    );
    await page.route(
      `**/v1/artifacts/${videoArtifactId}/versions*`,
      (route) =>
        route.fulfill({
          json: page_([{
            ...versionFixture(
              { ...notesArtifact, id: videoArtifactId },
              cut2,
              2,
              "video/webm",
              DEMO_WEBM.length,
            ),
            sha256: cutDigest,
          }]),
        }),
    );
    await page.route(
      `**/v1/artifact-versions/${cut2}/probe`,
      (route) =>
        route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          json: problem(404, "RESOURCE_NOT_FOUND"),
        }),
    );
    await page.route(
      `**/v1/artifact-versions/${cut2}/content*`,
      (route) =>
        route.fulfill({
          status: 200,
          headers: {
            "content-type": "video/webm",
            "content-length": String(DEMO_WEBM.length),
            etag: `"${cutDigest}"`,
          },
          body: DEMO_WEBM,
        }),
    );
    await expect(
      page.getByText(
        "The video needs your approval before Bakery publishes it.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Review the video" }).click();
    const pane = page.locator('[data-ui-region="step-approval"]');
    await expect(pane).toBeVisible();
    await expect(pane).toHaveAttribute("aria-label", "Video");
    const player = pane.locator("[data-video-cut]");
    await expect(player).toContainText("Cut 2");
    await expect(pane.locator("video")).toBeVisible();
    await expect(player).toContainText("0:30");
    await expect(pane.locator("[data-earlier-cuts]")).toContainText(
      "Cut 1 · 0:28",
    );
    await expect(pane.locator("[data-earlier-cuts]")).toContainText(
      /asked for changes to cut 1, /,
    );
    await expect(pane.locator("[data-earlier-cuts]")).toContainText(
      "“Cut the second scene shorter.”",
    );
    const video = (await pane.locator("video").boundingBox())!;
    const approve = (await page.getByRole("button", {
      name: "Approve",
      exact: true,
    }).boundingBox())!;
    expect(video.y).toBeLessThan(approve.y);
    await page.mouse.move(5, 5);
    await still(page, "task-video-cut");
    await page.getByRole("button", { name: "Request changes" }).click();
    const ask = page.getByRole("alertdialog", {
      name: "Ask for changes to the video?",
    });
    await expect(
      ask.getByText("An editor agent re-cuts the video from your note."),
    ).toBeVisible();
    await ask.getByRole("button", { name: "Ask for changes" }).click();
    await expect(ask.getByText("Say what to change.")).toBeVisible();
    await expect(ask.getByLabel("What to change")).toBeVisible();
    await page.mouse.move(5, 5);
    await still(page, "task-video-request-changes");
  });

  test("past the re-cut limit Request changes says it is the last round and promises no new cut (#442)", async ({ page }) => {
    const pane = await openVideoApproval(page, [
      videoCut(4, false),
      videoCut(3, true),
      videoCut(2, true),
      videoCut(1, true),
    ]);
    await expect(pane.locator("[data-video-cut]")).toContainText("Cut 4");
    await page.getByRole("button", { name: "Request changes" }).click();
    const ask = page.getByRole("alertdialog", {
      name: "Ask for changes to the video?",
    });
    await expect(
      ask.getByText(
        "This is the last round. If you ask for changes, the run stops without publishing a video.",
      ),
    ).toBeVisible();
    await expect(
      ask.getByText("An editor agent re-cuts the video from your note."),
    ).toHaveCount(0);
    await ask.getByLabel("What to change").fill("Brighter, please.");
    await ask.getByRole("button", { name: "Ask for changes" }).click();
    const said = page.locator(
      '[data-ui-region="step-approval-announcement"]',
    );
    await expect(said).toHaveText(
      "Changes asked for. That was the last re-cut, so the run stopped without publishing.",
    );
    await expect(page.getByText(/making cut 5/)).toHaveCount(0);
  });

  test("before the limit Request changes still promises the next cut (#442)", async ({ page }) => {
    await openVideoApproval(page, [
      videoCut(3, false),
      videoCut(2, true),
      videoCut(1, true),
    ]);
    await page.getByRole("button", { name: "Request changes" }).click();
    const ask = page.getByRole("alertdialog", {
      name: "Ask for changes to the video?",
    });
    await expect(
      ask.getByText("An editor agent re-cuts the video from your note."),
    ).toBeVisible();
    await ask.getByLabel("What to change").fill("Brighter, please.");
    await ask.getByRole("button", { name: "Ask for changes" }).click();
    await expect(
      page.locator('[data-ui-region="step-approval-announcement"]'),
    ).toHaveText(
      "Changes asked for. An editor agent is making cut 4 from your note.",
    );
  });

  test("the cut player states each fact once (#442)", async ({ page }) => {
    const pane = await openVideoApproval(page, [videoCut(1, false)], {
      status: "described",
      kind: "video",
      mediaType: "video/webm",
      byteLength: DEMO_WEBM.length,
      width: null,
      height: null,
      durationMs: 30_000,
      lineCount: null,
      utf8: null,
      code: null,
      limit: null,
      probedAt: stamp(21),
    });
    const player = pane.locator("[data-video-cut]");
    await expect(pane.locator("video")).toBeVisible();
    await expect(player).toContainText("0:30");
    const text = (await player.innerText()).replace(/\s+/g, " ");
    expect(text.match(/0:30/g)?.length ?? 0).toBe(1);
    expect(text).not.toContain("30 s");
  });

  test("after Request changes the run says which cut is being made, not that it ended (#442)", async ({ page }) => {
    await openContentRun(
      page,
      [["brief", "completed"], ["approve", "completed"], ["recut", "running"]],
      { task: { ...videoTask, status: "active", currentRunId: runId } },
      videoRead({
        scenes: [],
        cuts: [{
          number: 1,
          artifactId: "00000000-0000-4000-8000-000000000791",
          artifactVersionId: "00000000-0000-4000-8000-000000000793",
          publicationStatus: "current",
          durationMs: 28_000,
          sizeBytes: 3_900_000,
          mediaType: "video/webm",
          createdAt: stamp(21),
          decision: "request_changes",
          decidedBy: principalId,
          decidedAt: stamp(22),
          decisionNote: "Cut the second scene shorter.",
        }],
      }),
    );
    await expect(
      page.getByText(
        "Changes asked for. An editor agent is making cut 2 from your note.",
      ),
    ).toBeVisible();
    await expect(page.getByText("The run has ended.")).toHaveCount(0);
    await page.mouse.move(5, 5);
    await still(page, "task-video-recutting");
    const cutArtifactId = "00000000-0000-4000-8000-000000000791";
    const cut1 = "00000000-0000-4000-8000-000000000793";
    const cutDigest = createHash("sha256").update(DEMO_WEBM).digest("hex");
    await page.route(
      `**/v1/artifacts/${cutArtifactId}/versions*`,
      (route) =>
        route.fulfill({
          json: page_([{
            ...versionFixture(
              { ...notesArtifact, id: cutArtifactId },
              cut1,
              1,
              "video/webm",
              DEMO_WEBM.length,
            ),
            sha256: cutDigest,
          }]),
        }),
    );
    await page.route(
      `**/v1/artifact-versions/${cut1}/probe`,
      (route) =>
        route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          json: problem(404, "RESOURCE_NOT_FOUND"),
        }),
    );
    await page.route(
      `**/v1/artifact-versions/${cut1}/content*`,
      (route) =>
        route.fulfill({
          status: 200,
          headers: {
            "content-type": "video/webm",
            "content-length": String(DEMO_WEBM.length),
            etag: `"${cutDigest}"`,
          },
          body: DEMO_WEBM,
        }),
    );
    await page.getByRole("button", { name: "Review the video" }).click();
    const pane = page.locator('[data-ui-region="step-approval"]');
    await expect(pane).toBeVisible();
    await expect(pane.getByText("Making cut 2…")).toBeVisible();
    await expect(pane).toContainText("Cut the second scene shorter.");
    const player = pane.locator('[data-video-cut="1"]');
    await expect(player).toContainText("Cut 1");
    await expect(pane.locator("video")).toBeVisible();
    await expect(
      pane.getByRole("button", { name: "Approve", exact: true }),
    ).toHaveCount(0);
    await page.mouse.move(5, 5);
    await still(page, "task-video-recutting-pane");
  });
});

async function refuseGuestOutputs(page: Page) {
  await page.route(
    "**/v1/artifacts?*",
    (route) =>
      route.fulfill({
        status: 404,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "RESOURCE_NOT_FOUND",
          status: 404,
          code: "RESOURCE_NOT_FOUND",
          detail: "The server refused the request.",
          requestId: "00000000-0000-4000-8000-000000000110",
          traceId: "00000000-0000-4000-8000-000000000111",
          retryable: false,
        },
      }),
  );
  await page.route("**/v1/organizations", (route) =>
    route.fulfill({
      json: {
        items: [{
          id: organizationId,
          name: "Fixture Org",
          slug: "fixture",
          logo: null,
          metadata: {},
          defaultLocale: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
          role: "guest",
        }],
        nextCursor: null,
      },
    }));
}

test("a guest whose output reads are refused sees one line in the run and no outputs, delivery or badge", async ({ page }) => {
  await openRun(page, "running", { role: "guest" });
  await refuseGuestOutputs(page);
  await page.reload();
  const lines = page.getByTestId("outputs-no-access");
  await expect(lines).toHaveCount(1);
  await openRunTool(page);
  await expect(rawOutput(page)).toHaveCount(0);
  await expect(page.getByText("Raw output", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("delivery-section")).toHaveCount(0);
  await expect(page.getByTestId("outputs-no-access-pane")).toHaveCount(0);
  await expect(lines.first()).toHaveText(
    "You don't have access to this task's outputs. Ask an administrator.",
  );
  await expect(page.getByTestId("no-access")).toHaveCount(0);
  await expect(page.getByText(/You don.t have access to Artifact/))
    .toHaveCount(0);
  await expect(page.getByText("The changes could not be loaded."))
    .toHaveCount(0);
  await expect(page.getByText("Artifacts could not be loaded")).toHaveCount(0);
  await expect(page.getByText("The artifact could not be read.")).toHaveCount(
    0,
  );
  await expect(page.getByRole("heading", { name: "Current run" }))
    .toBeVisible();
  await expect(page.getByText(/Connection unknown/)).toHaveCount(0);
});

test("a guest sent no Raw output is told to ask the task's owner why a step failed (#1020)", async ({ page, isMobile }) => {
  await openRun(page, "failed", { role: "guest" }, [{
    ...stepFixture,
    status: "failed",
    error: { message: "fatal: boom" },
  }]);
  await refuseGuestOutputs(page);
  for (const read of ["requests", "requests/mine"]) {
    await page.route(
      `**/v1/runs/${runId}/${read}*`,
      (route) => route.fulfill({ json: { requests: [] } }),
    );
  }
  await page.route(
    (url) => url.pathname === `/v1/tasks/${taskId}/runs`,
    (route) => route.fulfill({ json: page_([runFixture("failed")]) }),
  );
  await page.reload();
  await expect(page.locator('[data-placement="line"]')).toHaveText(
    "This step failed. Bakery couldn't tell why. Ask the task's owner to look at it.",
  );
  await expect(page.getByText("Raw output", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toHaveCount(0);
  await expect(page.getByText("fatal: boom")).toHaveCount(0);
  await expect(page.getByText("What you were asked did not load."))
    .toHaveCount(0);
  await still(
    page,
    "run-unexplained-guest",
    undefined,
    isMobile ? {} : { scrollTo: page.locator("[data-placement=line]") },
  );
});

test("on a phone the task page gives its composer the bottom edge, with no bottom bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.getByRole("textbox", { name: "Message this task" }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Menu", exact: true }))
    .toHaveCount(0);
});
