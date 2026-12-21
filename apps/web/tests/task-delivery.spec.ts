import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { registerPageHealth } from "./helpers/page-health.ts";
import { laneBudgetMs } from "./helpers/lane-budget.ts";
import { expectReferenceCardUsable } from "./helpers/reference-card.ts";
import { still, transitionsFinished } from "./helpers/stills.ts";
import { presetRead } from "./helpers/preset-read.ts";
import { quietTaskReads } from "./helpers/quiet-task-reads.ts";
import { openRunTool } from "./helpers/run-view.ts";
import { expectOpensInTaskPanel } from "./helpers/panel-item.ts";

registerPageHealth(test);

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const id = uuid(12);
const runId = uuid(20);
const reviewId = uuid(300);
const OLD = "4be19c2".padEnd(40, "a");
const NEW = "91d0aa3".padEnd(40, "b");
const BASE = "a7254e7".padEnd(40, "c");
const sha = (digit: string) => digit.repeat(64);

const run = {
  id: runId,
  taskId: id,
  workflowVersionId: uuid(22),
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: BASE,
  workspaceBaseSha: null,
  requestedBy: uuid(1),
  inngestRunId: null,
  // Required since #921: the run's pinned environment.
  environment: "live",
  status: "running",
  budgetLimitUsd: "10.00",
  startedAt: "2026-01-01T00:00:01.000Z",
  finishedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:01:00.000Z",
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
};
const step = {
  id: uuid(21),
  runId,
  stepKey: "implement",
  iteration: 1,
  seatMemory: null,
  status: "completed",
  input: {},
  output: null,
  error: null,
  startedAt: "2026-01-01T00:00:02.000Z",
  finishedAt: "2026-01-01T00:00:03.000Z",
  createdAt: "2026-01-01T00:00:02.000Z",
  updatedAt: "2026-01-01T00:00:03.000Z",
  version: 1,
  handoffManifest: null,
};
const task = {
  id,
  applicationId: uuid(4),
  repositoryId: uuid(5),
  conversationId: uuid(6),
  parentTaskId: null,
  title: "Add partial refunds",
  description: "Persisted description",
  taskType: "feature",
  status: "draft",
  priority: 50,
  createdBy: uuid(1),
  currentRunId: runId,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
  repositoryProfileId: null,
  repositoryProfileRevision: null,
  repositoryProfileDigest: null,
  observationId: null,
  observationDigest: null,
  baseSha: BASE,
};

const at = (minute: number) => `2026-01-01T00:0${minute}:00.000Z`;
type Check = {
  name: string;
  head: string;
  result: string;
  minute: number;
  exitCode?: number | null;
  /** The server's reason; passed → verified, anything else → exit_nonzero by default. */
  reason?: string;
  /** `command` unless the check is a repository rule (title, description, commits). */
  kind?: string;
  durationMs?: number | null;
  /** The file version that holds the check's output. */
  evidence?: string | null;
  blockedHosts?: string[];
};
const checkRow = (
  {
    name,
    head,
    result,
    minute,
    exitCode = 0,
    reason,
    kind = "command",
    durationMs,
    evidence = null,
    blockedHosts,
  }: Check,
  n: number,
) => ({
  id: uuid(100 + n),
  runId,
  runStepId: null,
  pullRequestId: null,
  checkId: name,
  checkName: name,
  kind,
  ruleKey: kind === "title" ? "changeRequest.semanticTitle" : null,
  headSha: head,
  baseSha: BASE,
  profileDigest: null,
  policyDigest: sha("c"),
  subjectDigest: sha("a"),
  checkerDigest: null,
  titleDigest: null,
  bodyDigest: null,
  mergeMessageDigest: null,
  commitSelectionDigest: null,
  result,
  ...(blockedHosts === undefined ? {} : { blockedHosts }),
  reason: reason ??
    (result === "passed"
      ? "verified"
      : result === "pending"
      ? "awaiting_result"
      : "exit_nonzero"),
  exitCode: result === "pending" ? null : exitCode,
  durationMs: durationMs !== undefined
    ? durationMs
    : result === "pending"
    ? null
    : 1000,
  outputDigest: null,
  evidenceVersionId: evidence,
  providerRunId: null,
  createdAt: at(minute),
  updatedAt: at(minute),
  version: 1,
});
const reviewRow = (
  over: {
    head: string;
    status: string;
    findings: number;
    blocking: number;
    minute: number;
    /** A person accepted the review anyway. */
    accepted?: { at: string; reason: string; by?: string };
  },
) => ({
  id: reviewId,
  runId,
  runStepId: uuid(21),
  ordinal: 0,
  pullRequestId: null,
  reviewerSessionId: uuid(31),
  reviewerPrincipalId: uuid(32),
  implementerSessionId: uuid(33),
  implementerPrincipalId: uuid(34),
  headSha: over.head,
  baseSha: BASE,
  policyDigest: sha("c"),
  status: over.status,
  findingCount: over.findings,
  blockingCount: over.blocking,
  artifactVersionId: null,
  createdAt: at(over.minute),
  updatedAt: at(over.minute),
  version: 1,
  acceptedBy: over.accepted ? uuid(77) : null,
  acceptedByName: over.accepted?.by ?? null,
  acceptedAt: over.accepted?.at ?? null,
  acceptReason: over.accepted?.reason ?? null,
});
const findingRow = (
  n: number,
  severity: string,
  body: string,
  path = "src/payments/refund.ts",
) => ({
  id: uuid(400 + n),
  reviewCycleId: reviewId,
  fingerprint: sha(String(n)),
  severity,
  path,
  line: 88,
  body,
  status: "open",
  resolutionArtifactId: null,
  remoteCommentId: null,
  createdAt: at(3),
  updatedAt: at(3),
  version: 1,
});
const decisionRow = (
  ordinal: number,
  decision: string,
  reason: string,
  head: string,
  fingerprints: string[] = [],
  /** The checks a repair was asked to fix, by id. */
  failed: string[] = [],
) => ({
  id: uuid(500 + ordinal),
  runId,
  ordinal,
  reviewCycleId: null,
  decision,
  reason,
  headSha: head,
  baseSha: BASE,
  policyDigest: sha("c"),
  failedChecks: failed.map((checkId, index) => ({
    checkRunId: uuid(900 + index),
    checkId,
    result: "failed",
    reason: "exit_nonzero",
    exitCode: 1,
  })),
  blockingFingerprints: fingerprints,
  limits: { maxRepairCycles: 2, maxLoopDurationMs: 600000, maxFindings: 25 },
  createdAt: at(4 + ordinal),
  updatedAt: at(4 + ordinal),
  version: 1,
});

/** A tracked pull request as `pullRequests.list` returns it. */
const pullRequestRow = (
  providerNumber: number,
  over: Record<string, unknown> = {},
) => ({
  id: uuid(600 + providerNumber),
  taskId: id,
  repositoryId: uuid(13),
  runId,
  providerNumber,
  url: `https://github.com/o/r/pull/${providerNumber}`,
  headSha: NEW,
  baseSha: BASE,
  status: "open",
  mergedSha: null,
  createdAt: at(6),
  updatedAt: at(6),
  version: 1,
  // What the server says about merging: may this person, and with what method.
  mayMerge: true,
  mergeMethod: "squash",
  // The branch it merges into: named in the cards and sent when a merge is queued.
  targetBranch: "main",
  ...over,
});

/** A queued merge as `mergeEntries.list` returns it, newest first. */
const mergeEntryRow = (
  status:
    | "queued"
    | "validating"
    | "merging"
    | "merged"
    | "blocked"
    | "canceled",
  over: Record<string, unknown> = {},
) => ({
  id: uuid(900),
  pullRequestId: uuid(600 + 482),
  repositoryId: uuid(13),
  targetBranch: "main",
  expectedHeadSha: NEW,
  expectedBaseSha: BASE,
  status,
  externalEffectId: null,
  runId,
  policyDigest: sha("c"),
  reviewCycleId: reviewId,
  createdAt: at(7),
  updatedAt: at(8),
  version: 1,
  blockedReason: null,
  requestedBy: uuid(1),
  requestedByName: "Ana",
  ...over,
});

/** An entry the queue stopped, with the reason it recorded. */
const stoppedEntry = (blockedReason: string | null) =>
  mergeEntryRow("blocked", { blockedReason });

const mergeAttemptRow = (
  state: "merged" | "refused" | "unknown",
  over: Record<string, unknown> = {},
) => ({
  id: uuid(800),
  pullRequestId: uuid(600 + 482),
  providerNumber: 482,
  repositoryId: uuid(13),
  baseBranch: "main",
  expectedHeadSha: NEW,
  state,
  providerStatus: state === "refused" ? 405 : null,
  mergedSha: state === "merged" ? sha("9") : null,
  createdAt: at(7),
  settledAt: state === "unknown" ? null : at(7),
  ...over,
});

type Scenario = {
  checks: Check[];
  review?: Parameters<typeof reviewRow>[0];
  findings?: ReturnType<typeof findingRow>[];
  decisions?: ReturnType<typeof decisionRow>[];
  /** The task's pull requests, as `pullRequests.list` returns them (oldest first). */
  pullRequests?: ReturnType<typeof pullRequestRow>[];
  /** The chosen pull request's merge attempts, newest first. */
  mergeAttempts?: ReturnType<typeof mergeAttemptRow>[];
  /** The chosen pull request's queued merges, newest first. */
  mergeEntries?: ReturnType<typeof mergeEntryRow>[];
  deployments?: ReturnType<typeof deploymentRow>[];
  role?: "admin" | "developer" | "viewer";
  trace?: ReturnType<typeof traceBody>;
  checkHosts?: string[];
  repositoryArchived?: boolean;
  repositoryRead?: "fails" | Promise<void>;
  checkHostsRead?: "fails" | Promise<void>;
};
const traceBody = (over: Record<string, unknown> = {}) => ({
  runId,
  issue: {
    id: uuid(40),
    key: "acme/web#7",
    url: "https://github.com/acme/web/issues/7",
    state: "open",
  },
  run: { id: runId, taskId: id, status: "succeeded" },
  candidate: { headSha: NEW, baseSha: OLD, policyDigest: null },
  checks: [],
  review: null,
  repairs: { tries: 0, remaining: 3, exhausted: false },
  mergeBlocked: false,
  missingEvidence: [] as string[],
  pullRequest: {
    id: uuid(30),
    url: "https://github.com/o/r/pull/482",
    providerNumber: 482,
  },
  merge: { state: "merged", mergedSha: sha("9").slice(0, 40), attemptId: null },
  deployment: null as Record<string, unknown> | null,
  pendingApproval: null,
  allowedActions: [] as string[],
  ...over,
});
const traceDeployment = (
  status: string,
  over: Record<string, unknown> = {},
) => ({
  id: uuid(950),
  environment: "staging",
  revision: NEW,
  status,
  health: status === "healthy" ? "healthy" : "degraded",
  rollback: {
    available: true,
    failed: false,
    previousRevision: sha("4").slice(0, 40),
  },
  ...over,
});
const deploymentRow = (
  status: string,
  over: Record<string, unknown> = {},
) => ({
  id: uuid(950),
  repositoryId: uuid(13),
  runId,
  environment: "staging",
  commitSha: NEW,
  artifactDigest: `sha256:${"d".repeat(64)}`,
  previousDeploymentId: uuid(949),
  previousCommitSha: sha("4").slice(0, 40),
  status,
  externalEffectId: null,
  healthEvidenceId: null,
  rollbackFailed: false,
  createdAt: at(7),
  updatedAt: at(7),
  version: 3,
  ...over,
});
const page_ = <T>(items: T[]) => ({ items, nextCursor: null });

const problemBody = (status: number, code: string, reason?: string) => ({
  type: "about:blank",
  title: code,
  status,
  code,
  detail: code,
  requestId: uuid(110),
  traceId: uuid(111),
  retryable: false,
  // The rule a refused merge names: a conflict or failed precondition only.
  ...(reason === undefined ? {} : { reason }),
});

/** The run-stage approval the server asks when a clean candidate needs a person. */
const approvalRow = (over: Record<string, unknown> = {}) => ({
  id: uuid(700),
  kind: "approval",
  taskId: id,
  conversationId: uuid(30),
  turnId: null,
  runId: null,
  prompt: "Approve the reviewed change 91d0aa3bbbbb before it may merge",
  status: "open",
  subjectType: "run_stage",
  // The delivery decision the approval was asked about: ordinal 0.
  subjectId: uuid(500),
  subjectDigest: sha("d"),
  scope: { stage: "review", runId, headSha: NEW, repositoryId: uuid(40) },
  policyDigest: sha("c"),
  decision: null,
  decisionComment: null,
  decidedBy: null,
  decidedAt: null,
  consumedAt: null,
  consumedByRunId: null,
  revokedAt: null,
  revokedBy: null,
  expiresAt: null,
  createdAt: at(6),
  updatedAt: at(6),
  version: 4,
  mayDecide: true,
  ...over,
});
type ApprovalRow = ReturnType<typeof approvalRow>;

type Posted = {
  id: string;
  key: string | undefined;
  body: Record<string, unknown>;
};
type ApprovalsMock = {
  approvals: ApprovalRow[];
  posted: Posted[];
  /** Answers a decision instead of the default (accepting it). */
  reply?: (route: Route, mock: ApprovalsMock) => Promise<void>;
  /** While true the list read fails with a 500. */
  listFails: boolean;
};

/** Serves the task's approvals and records every decision sent. */
async function mockApprovals(
  page: Page,
  approvals: ApprovalRow[],
  reply?: ApprovalsMock["reply"],
): Promise<ApprovalsMock> {
  const mock: ApprovalsMock = {
    approvals,
    posted: [],
    reply,
    listFails: false,
  };
  await page.route(
    "**/v1/approvals?*",
    (route) =>
      mock.listFails
        ? route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          json: problemBody(500, "INTERNAL_ERROR"),
        })
        : route.fulfill({ json: page_(mock.approvals) }),
  );
  await page.route("**/v1/approvals/*/decision", async (route) => {
    const request = route.request();
    const approvalId = request.url().split("/approvals/")[1].split("/")[0];
    const body = request.postDataJSON() as Record<string, unknown>;
    mock.posted.push({
      id: approvalId,
      key: request.headers()["idempotency-key"],
      body,
    });
    if (mock.reply) return await mock.reply(route, mock);
    const found = mock.approvals.find((entry) => entry.id === approvalId)!;
    const decided = {
      ...found,
      status: "answered",
      decision: body.decision as string,
      decisionComment: (body.comment as string | undefined) ?? null,
      decidedBy: uuid(1),
      decidedAt: at(8),
      version: found.version + 1,
    };
    mock.approvals = mock.approvals.map((entry) =>
      entry.id === approvalId ? decided : entry
    );
    return route.fulfill({ json: decided });
  });
  return mock;
}

const FAILED_RUN = {
  status: "failed",
  finishedAt: "2026-01-01T00:01:00.000Z",
};

async function mockRun(page: Page, over: Record<string, unknown> = {}) {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: task }),
  );
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: { ...run, ...over } }),
  );
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) => route.fulfill({ json: page_([step]) }),
  );
  await page.route(`**/v1/runs/${runId}/controls`, (route) =>
    route.fulfill({
      json: {
        runId,
        actions: ["pause", "resume", "cancel", "interrupt"].map((action) => ({
          action,
          canRequest: true,
          reason: "allowed",
        })),
      },
    }));
  await page.route(
    "**/v1/artifacts?*",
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

async function mockDelivery(page: Page, scenario: Scenario) {
  await page.route(
    `**/v1/runs/${runId}/checks*`,
    (route) => route.fulfill({ json: page_(scenario.checks.map(checkRow)) }),
  );
  await page.route(`**/v1/runs/${runId}/reviews*`, (route) =>
    route.fulfill({
      json: page_(scenario.review ? [reviewRow(scenario.review)] : []),
    }));
  await page.route(
    `**/v1/reviews/${reviewId}/findings*`,
    (route) => route.fulfill({ json: page_(scenario.findings ?? []) }),
  );
  await page.route(
    `**/v1/runs/${runId}/delivery`,
    (route) =>
      scenario.trace === undefined
        ? route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          json: problemBody(404, "RESOURCE_NOT_FOUND"),
        })
        : route.fulfill({ json: scenario.trace }),
  );
  await page.route(
    `**/v1/runs/${runId}/delivery-decisions*`,
    (route) => route.fulfill({ json: page_(scenario.decisions ?? []) }),
  );
  // No approval unless a test serves one with `mockApprovals` (registered
  // later, so it wins).
  await page.route(
    "**/v1/approvals?*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  // The "After approval" group's read: no pull request unless the scenario
  // serves one, which is the "nothing known" state.
  await page.route(
    "**/v1/pull-requests?*",
    (route) => route.fulfill({ json: page_(scenario.pullRequests ?? []) }),
  );
  // The attempts read: none unless the scenario serves some. Read per request,
  // so a test that settles an attempt changes what the next read returns.
  await page.route(
    "**/v1/merge-attempts?*",
    (route) => route.fulfill({ json: page_(scenario.mergeAttempts ?? []) }),
  );
  await page.route(
    "**/v1/deployments?*",
    (route) => route.fulfill({ json: page_(scenario.deployments ?? []) }),
  );
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: scenario.role ?? "admin",
          capabilities: ["run:write"],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === `/v1/repositories/${uuid(5)}`,
    async (route) => {
      if (scenario.repositoryRead === "fails") {
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          json: problemBody(500, "INTERNAL_ERROR"),
        });
      }
      if (scenario.repositoryRead !== undefined) {
        await scenario.repositoryRead;
      }
      return route.fulfill({
        json: {
          id: uuid(5),
          applicationId: uuid(4),
          slug: "api-service",
          integrationConnectionId: uuid(8),
          providerRepoId: "5001",
          owner: "acme",
          name: "api-service",
          defaultBranch: "main",
          activeProfileId: null,
          nextProfileRevision: 1,
          archivedAt: scenario.repositoryArchived === true
            ? "2026-01-01T12:00:00.000Z"
            : null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          version: 1,
        },
      });
    },
  );
  await page.route(
    "**/v1/repositories/*/check-hosts",
    async (route) => {
      if (scenario.checkHostsRead === "fails") {
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          json: problemBody(500, "INTERNAL_ERROR"),
        });
      }
      if (scenario.checkHostsRead !== undefined) {
        await scenario.checkHostsRead;
      }
      return route.fulfill({
        headers: { etag: '"1"' },
        json: {
          repositoryId: uuid(5),
          version: 1,
          hosts: (scenario.checkHosts ?? []).map((host) => ({
            host,
            source: "added",
            foundIn: null,
            addedByName: "Ada Lovelace",
            addedAt: "2026-01-01T12:00:00.000Z",
          })),
          removedDefaults: [],
          defaultsReadable: true,
          updatedAt: "2026-01-01T12:00:00.000Z",
        },
      });
    },
  );
  // The queued merges: none unless the scenario serves some. Read per request,
  // like the attempts, so a test that queues one changes the next read.
  await page.route(
    "**/v1/merge-entries?*",
    (route) => route.fulfill({ json: page_(scenario.mergeEntries ?? []) }),
  );
}

const CLEAN: Scenario = {
  checks: [
    { name: "tests", head: NEW, result: "passed", minute: 1 },
    { name: "lint", head: NEW, result: "passed", minute: 1 },
  ],
  review: {
    head: NEW,
    status: "approved",
    findings: 2,
    blocking: 0,
    minute: 2,
  },
  decisions: [decisionRow(0, "proceed", "clean", NEW)],
};
const FIXING: Scenario = {
  checks: [
    { name: "tests", head: OLD, result: "failed", minute: 1, exitCode: 1 },
    { name: "lint", head: OLD, result: "passed", minute: 1 },
    { name: "tests", head: NEW, result: "pending", minute: 5 },
  ],
  review: {
    head: OLD,
    status: "changes_requested",
    findings: 3,
    blocking: 2,
    minute: 2,
  },
  findings: [
    findingRow(
      1,
      "note",
      "Consider naming the constant for the retry limit.",
      "src/retry.ts",
    ),
    findingRow(
      2,
      "blocker",
      "Refund amount is not validated against the original charge.",
    ),
    findingRow(
      3,
      "major",
      "No test covers the partial refund path.",
      "tests/refund_test.ts",
    ),
  ],
  decisions: [decisionRow(0, "repair", "repair_selected", OLD)],
};
const STOPPED: Scenario = {
  checks: [{ name: "tests", head: NEW, result: "passed", minute: 1 }],
  review: {
    head: NEW,
    status: "changes_requested",
    findings: 1,
    blocking: 1,
    minute: 2,
  },
  findings: [
    findingRow(
      2,
      "blocker",
      "Refund amount is not validated against the original charge.",
    ),
  ],
  decisions: [
    decisionRow(0, "repair", "repair_selected", OLD),
    decisionRow(1, "repair", "repair_selected", NEW),
    decisionRow(2, "stop", "repair_cycles_exhausted", NEW, [sha("2")]),
  ],
};

const ALL_USED: Scenario = {
  ...STOPPED,
  decisions: [
    decisionRow(0, "repair", "repair_selected", OLD),
    {
      ...decisionRow(1, "stop", "repair_cycles_exhausted", NEW, [sha("2")]),
      limits: {
        maxRepairCycles: 8,
        maxLoopDurationMs: 600000,
        maxFindings: 25,
      },
    },
  ],
};

/** Opens a disclosure's summary once; a closed one holds its content in the page already. */
const openLink = async (section: Locator, testId: string) => {
  const link = section.getByTestId(testId);
  if ((await link.getAttribute("open")) === null) {
    await link.locator("summary").first().click();
  }
  return link;
};

test("loading shows the shape of what is coming: one banner block and two rows", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  await stubSidePanel(page);
  await page.route(`**/v1/runs/${runId}/checks*`, () => {});
  await page.goto(`/tasks/${id}?tool=checks`);
  const loading = page.getByTestId("delivery-section").getByRole("status");
  await expect(loading.locator('[data-shape="surface"]')).toHaveCount(1);
  await expect(loading.locator('[data-shape="row"]')).toHaveCount(2);
  await still(page, "delivery-loading");
});

test("a clean run says nothing is waiting, offers no buttons and lists nothing that needs attention", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  // The side panel loads (nothing to show) rather than reporting an error, so
  // the stills show no banner that has nothing to do with the card.
  await stubSidePanel(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  await expect(section.getByRole("heading", { name: "Delivery", level: 2 }))
    .toBeVisible();
  const now = section.getByTestId("delivery-now");
  await expect(now).toContainText("Nothing is waiting for you");
  await expect(now.getByRole("button")).toHaveCount(0);
  await expect(now).toHaveAttribute("data-variant", "success");
  // The old purpose line is gone: the headline already says where it stands.
  await expect(section).not.toContainText("Whether this change is ready");
  await expect(section).not.toContainText("release");
  // Nothing needs attention, so no list is drawn; what is settled is one short line each.
  await expect(section.getByTestId("delivery-attention")).toHaveCount(0);
  await expect(section.getByTestId("delivery-settled-checks")).toHaveText(
    "2 checks passed",
  );
  await expect(section.getByTestId("delivery-settled-review")).toHaveText(
    "Review found nothing blocking",
  );
  // The step list, its marks and its chips are gone. Two links hold the rest,
  // and "What Bakery tried" is not drawn when nothing was tried.
  await expect(section.getByRole("list", { name: "Delivery steps" }))
    .toHaveCount(0);
  await expect(section.getByTestId("delivery-tried")).toHaveCount(0);
  const details = section.getByTestId("delivery-details");
  await expect(details).not.toHaveAttribute("open");
  await openLink(section, "delivery-details");
  await expect(details).toContainText("Commit 91d0aa3 on top of a7254e7");
  // The commit in the sentence is a reference: keyboard focus opens its card
  // with the whole id.
  const head = details.locator(
    '[data-ui-component="reference"][data-kind="commit"]',
    { hasText: "91d0aa3" },
  ).first();
  await page.keyboard.press("Shift");
  await head.locator("[data-reference-trigger]").focus();
  await expect(head.getByRole("group", { name: "Commit" })).toContainText(NEW);
  const refCard = head.getByRole("group", { name: "Commit" });
  await expectReferenceCardUsable(refCard);
  const onPhone = (page.viewportSize()?.width ?? 1440) <= 743;
  // Close is drawn only where the card is the phone sheet.
  await expect(refCard.getByRole("button", { name: "Close" })).toHaveCount(
    onPhone ? 1 : 0,
  );
  if (onPhone) {
    const box = await refCard.boundingBox();
    const bottomNav = page.locator('[data-ui-component="bottomNav"]');
    const floor = await bottomNav.count()
      ? (await bottomNav.boundingBox())?.y ?? 0
      : page.viewportSize()?.height ?? 0;
    expect(box).not.toBeNull();
    const gap = floor - ((box?.y ?? 0) + (box?.height ?? 0));
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(24);
  }
  if (STILLS !== undefined) {
    const phone = (page.viewportSize()?.width ?? 1440) <= 743;
    // The whole window, not a crop: on a phone the card is a sheet fixed to the
    // window's bottom, which a crop of the Details block would not contain.
    await page.screenshot({
      path: `${STILLS}/delivery-reference-card-${
        phone ? "phone" : "desktop"
      }-light.png`,
    });
  }
  if (onPhone) {
    // Close puts the sheet away, and the message box takes a tap again.
    await refCard.getByRole("button", { name: "Close" }).click();
    await expect(refCard).toHaveCount(0);
    const composer = page.getByPlaceholder("Ask the agent to do something…");
    await composer.click();
    await expect(composer).toBeFocused();
    // A tap outside the reference also closes the sheet. Focus stays on the id
    // (on iOS a tap on plain text does not blur it), so only the outside-tap
    // handler can close the sheet here.
    await head.locator("[data-reference-trigger]").click();
    await expect(refCard).toBeVisible();
    await expect(head.locator("[data-reference-trigger]")).toBeFocused();
    await page.evaluate(() =>
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      )
    );
    await expect(refCard).toHaveCount(0);
  }
  await expect(details.getByTestId("delivery-checks-rows")).toContainText(
    "tests",
  );
  await expect(details.getByTestId("delivery-checks-rows")).toContainText(
    "lint",
  );
  await expect(details).toContainText(
    "Approved by the reviewing agent · 2 notes, nothing blocking",
  );
  for (
    const absent of ["Fixing", "Pull request", "Release", "Needs attention"]
  ) {
    await expect(section).not.toContainText(absent);
  }
  await expect(
    section.getByRole("button", { name: /approve|reject|request changes/i }),
  ).toHaveCount(0);
});

test("results for an older commit are said once, in the headline, and the card says a fix is running", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, FIXING);
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  const now = section.getByTestId("delivery-now");
  await expect(now).toContainText("Bakery is fixing this");
  // No count in the headline: "What Bakery tried" says how many checks each try was asked to fix.
  await expect(now).toContainText(
    "It is working on the problems it found. Nothing for you to do yet.",
  );
  await expect(now).not.toContainText(/\d+ checks?\. Nothing/);
  await expect(now).toHaveAttribute("data-variant", "information");
  // The count never breaks across lines ("try 1 of" / "2" on a phone).
  expect(await now.getByRole("heading").textContent()).toContain(
    "try\u00a01\u00a0of\u00a02",
  );
  // One state, one place: no second notice and no "Older commit" chip repeat it.
  await expect(section.getByTestId("delivery-out-of-date")).toHaveCount(0);
  await expect(section.getByText(/^Older commit [0-9a-f]{7}$/)).toHaveCount(0);
  // Results that no longer count are never drawn as passed, and the old
  // commit's findings are not a thing to attend to now.
  await expect(section.getByTestId("delivery-attention")).toHaveCount(0);
  // One check so far: "check", not "checks".
  await expect(section.getByTestId("delivery-settled-checks")).toHaveText(
    "0 of 1 check finished",
  );
  const details = await openLink(section, "delivery-details");
  await expect(details).toContainText("Earlier results, for commit 4be19c2");
  // A check still running has no time yet; it is not a repository rule.
  await expect(details.getByTestId("delivery-checks-rows").first()).not
    .toContainText("Repository rule");
  const tried = await openLink(section, "delivery-tried");
  await expect(tried).toContainText("Try 1");
});

test("a stopped run names the reason once, lists what remains, and its one button moves focus to the message box", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  const now = section.getByTestId("delivery-now");
  await expect(now).toContainText("Bakery could not fix this");
  await expect(now).toContainText(
    "It stopped after 2 tries. Nothing was merged. Send a message to say what to do next.",
  );
  await expect(now).toHaveAttribute("data-variant", "warning");
  // What remains is in the list, not in the headline.
  const attention = section.getByTestId("delivery-attention");
  await expect(attention).toContainText("Needs attention");
  await expect(attention).toContainText("Review finding");
  await expect(attention).toContainText(
    "Refund amount is not validated against the original charge.",
  );
  // The tries are behind a closed link, and the try count is said nowhere else.
  const tried = section.getByTestId("delivery-tried");
  await expect(tried).not.toHaveAttribute("open");
  await openLink(section, "delivery-tried");
  await expect(tried).toContainText("Try 2");
  await expect(now.getByRole("button")).toHaveCount(2);
  await now.getByRole("button", { name: "Tell Bakery what to change" }).click();
  await expect(page.locator("#task-message-field")).toBeFocused();
});

const CHECK_DID_NOT_START: Scenario = {
  checks: [
    { name: "lint", head: NEW, result: "passed", minute: 1 },
    {
      name: "install",
      head: NEW,
      result: "unavailable",
      minute: 1,
      reason: "command_not_started",
      exitCode: null,
      durationMs: null,
    },
  ],
  decisions: [
    decisionRow(0, "repair", "repair_selected", OLD),
    decisionRow(1, "stop", "checks_unavailable", NEW),
  ],
};

test("a run stopped by a check that did not start names the check and the cause (#2214)", async ({ page }) => {
  await mockRun(page, FAILED_RUN);
  await mockDelivery(page, CHECK_DID_NOT_START);
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-section").getByTestId("delivery-now");
  await expect(now).toContainText("Some checks could not run");
  await expect(now).toContainText(
    "The install check has no result, so the change cannot be judged. The tool was found, but its command did not start, even after a second try.",
  );
  await transitionsFinished(page);
  await still(page, "stopped-check-did-not-start");
});

const DISPUTED_FINDING =
  "Refund amount is not validated against the original charge.";
const disputeStop = decisionRow(1, "stop", "dispute_upheld", NEW, [sha("2")]);
const disputed = (
  stop: ReturnType<typeof decisionRow> & { dispute?: object },
): Scenario => ({
  ...STOPPED,
  decisions: [decisionRow(0, "repair", "repair_selected", OLD), stop],
});

for (
  const [name, scenario] of [
    ["a stop", STOPPED],
    ["checks that did not pass", {
      checks: [{ name: "tests", head: NEW, result: "failed", minute: 1 }],
      review: CLEAN.review,
      decisions: CLEAN.decisions,
    }],
  ] as const
) {
  test(`a failed run leaves the next step to the card for ${name} (#429)`, async ({ page }) => {
    await mockRun(page, FAILED_RUN);
    await mockDelivery(page, scenario);
    await page.goto(`/tasks/${id}?tool=checks`);
    await expect(page.getByTestId("delivery-now")).toContainText(
      "Send a message to say what to do next.",
    );
    await expect(page.locator('[data-placement="line"]')).toHaveCount(0);
  });
}

test("a failed run with no delivery card still says what to do next (#429)", async ({ page }) => {
  await mockRun(page, FAILED_RUN);
  await mockDelivery(page, { checks: [] });
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(page.locator('[data-placement="line"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await expect(page.getByTestId("delivery-section")).toHaveCount(0);
});

test("a disputed finding says the fix and the review disagree and links both documents (#429)", async ({ page }) => {
  await mockRun(page, FAILED_RUN);
  await mockDelivery(
    page,
    disputed({
      ...disputeStop,
      dispute: {
        findingBody: DISPUTED_FINDING,
        reviewArtifactId: uuid(701),
        fixReportArtifactId: uuid(702),
      },
    }),
  );
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-section").getByTestId("delivery-now");
  await expect(now).toContainText("The fix and the review disagree");
  await expect(now).toContainText(
    `The fix says "${DISPUTED_FINDING}" isn't a real problem, and the next review still blocks on it. Read both, then start a new run.`,
  );
  await expect(now).toHaveAttribute("data-variant", "warning");
  await expect(page.getByText("Send a message with Ask agent to try again."))
    .toHaveCount(0);
  await expect(now.getByRole("button")).toHaveCount(0);
  await expect(now.getByRole("link", { name: "Open the review" }))
    .toHaveAttribute("href", `/tasks/${id}/artifacts/${uuid(701)}`);
  await expect(now.getByRole("link", { name: "Open the fix report" }))
    .toHaveAttribute("href", `/tasks/${id}/artifacts/${uuid(702)}`);
});

test("a disputed stop with no documents to open says what happened and offers no dead link (#429)", async ({ page }) => {
  await mockRun(page, FAILED_RUN);
  await mockDelivery(page, disputed(disputeStop));
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-section").getByTestId("delivery-now");
  await expect(now).toContainText(
    "The fix disputed a blocking finding, and the next review still blocks on it. Start a new run.",
  );
  await expect(now).not.toContainText("Read");
  await expect(now.getByRole("link")).toHaveCount(0);
  await expect(now.locator(".ui-inline:empty")).toHaveCount(0);
});

for (
  const [name, verdictArtifactId, next] of [
    ["its review to open", uuid(703), "Read the review, then start a new run."],
    ["no document to open", null, "Start a new run."],
  ] as const
) {
  test(`a review of the built work that asks for changes stops with ${name} (#429)`, async ({ page, isMobile }) => {
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await mockRun(page, { ...FAILED_RUN, stage: "review" });
    await quietTaskReads(page);
    const stop = {
      ...decisionRow(1, "stop", "verifier_requested_changes", NEW),
      verdictArtifactId,
    };
    await mockDelivery(page, {
      ...CLEAN,
      decisions: [...CLEAN.decisions, stop],
    });
    await page.goto(`/tasks/${id}?tool=checks`);
    const now = page.getByTestId("delivery-section").getByTestId(
      "delivery-now",
    );
    await expect(page.locator('[data-ui-region="task-status"]')).toHaveText(
      "Review · Failed",
    );
    await expect(now).toContainText("The review asked for changes");
    await expect(now).toContainText(
      `The review of the built work asked for changes, so it can't merge. ${next}`,
    );
    await expect(now).toHaveAttribute("data-variant", "warning");
    await expect(page.getByTestId("delivery-settled-checks"))
      .toContainText("2 checks passed");
    await expect(page.getByTestId("delivery-settled-review")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Merge", exact: true }))
      .toHaveCount(0);
    if (verdictArtifactId === null) {
      await expect(now.getByRole("link")).toHaveCount(0);
      return;
    }
    await expect(now.getByRole("link", { name: "Open the review" }))
      .toHaveAttribute("href", `/tasks/${id}/artifacts/${verdictArtifactId}`);
    await still(page, "verdict-stop");
  });
}

for (const signInExpired of [true, false]) {
  test(
    `a review that stopped ${
      signInExpired
        ? "on an expired sign-in names it"
        : "for no reviewer says so"
    } (#1962)`,
    async ({ page, isMobile }) => {
      await page.setViewportSize(
        isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      );
      await mockRun(page, { ...FAILED_RUN, stage: "review" });
      await quietTaskReads(page);
      await page.route(`**/v1/runs/${runId}/steps*`, (route) =>
        route.fulfill({
          json: page_([step, {
            ...step,
            id: uuid(23),
            stepKey: "review",
            iteration: 0,
            status: "failed",
            error: {
              code: signInExpired ? "login_expired" : "REVIEWER_UNAVAILABLE",
            },
          }]),
        }));
      await page.route(
        `**/v1/runs/${runId}/steps/*/given*`,
        (route) =>
          route.fulfill({
            json: {
              stepKey: "review",
              startedAt: null,
              ranAnAgent: false,
              facts: [],
              factsOmitted: 0,
              documents: [],
              folders: [],
              documentsHidden: 0,
              documentsGone: 0,
              documentsUnchecked: 0,
            },
          }),
      );
      const retries: unknown[] = [];
      await page.route(`**/v1/runs/${runId}/retries`, async (route) => {
        retries.push(route.request().postDataJSON());
        await route.fulfill({ status: 409, json: {} });
      });
      await mockDelivery(page, {
        ...CLEAN,
        decisions: [
          ...CLEAN.decisions,
          decisionRow(1, "stop", "reviewer_unavailable", NEW),
        ],
      });
      await page.route(
        "**/v1/organizations/*/effective-access",
        (route) =>
          route.fulfill({
            json: {
              organizationId:
                new URL(route.request().url()).pathname.split("/")[3],
              role: "developer",
              capabilities: ["run:write", "run:control"],
            },
          }),
      );
      await page.goto(`/tasks/${id}?tool=checks`);
      const section = page.getByTestId("delivery-section");
      const now = section.getByTestId("delivery-now");
      const expired =
        "The reviewing agent's sign-in expired. Sign it in again on the machine, then press Try again.";
      await expect(section.getByTestId("delivery-settled-review"))
        .toHaveText("Review did not run to the end");
      await expect(section).not.toContainText("Review found nothing blocking");
      await expect(page.getByRole("button", { name: "What it was given" }))
        .toHaveCount(0);
      const tryAgain = now.getByRole("button", { name: "Try again" });
      if (signInExpired) {
        await expect(now).toContainText(expired);
        await expect(tryAgain).toBeVisible();
        await expect(
          now.getByRole("button", { name: "Tell Bakery what to change" }),
        )
          .toBeVisible();
        await still(page, "review-sign-in-expired");
        await tryAgain.click();
        await expect.poll(() => retries).toEqual([{ fromStepId: uuid(23) }]);
        await expect(now.getByRole("alert")).toContainText(
          "Bakery can't try this step again. Start a new run instead.",
        );
      } else {
        await expect(now).not.toContainText(expired);
        await expect(tryAgain).toHaveCount(0);
      }
    },
  );
}

test("a disputed stop with one document links it and says to read it (#429)", async ({ page }) => {
  await mockRun(page, FAILED_RUN);
  await mockDelivery(
    page,
    disputed({
      ...disputeStop,
      dispute: {
        findingBody: DISPUTED_FINDING,
        reviewArtifactId: null,
        fixReportArtifactId: uuid(702),
      },
    }),
  );
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-section").getByTestId("delivery-now");
  await expect(now).toContainText(
    "and the next review still blocks on it. Read it, then start a new run.",
  );
  await expect(now.getByRole("link")).toHaveText(["Open the fix report"]);
});

const allowanceAnswer = () => ({
  runId,
  kind: "repair_loop",
  addedTries: 3,
  decisionId: uuid(503),
  repeatKey: null,
});

async function mockMoreTries(
  page: Page,
  reply: { status: number; reason?: string; added?: number },
  onPost: () => unknown = () => {},
) {
  const posted: { body: unknown; key: string | undefined }[] = [];
  await page.route(`**/v1/runs/${runId}/repair-allowances`, (route) => {
    const request = route.request();
    posted.push({
      body: request.postDataJSON(),
      key: request.headers()["idempotency-key"],
    });
    onPost();
    if (reply.status < 300) {
      return route.fulfill({
        json: {
          ...allowanceAnswer(),
          addedTries: reply.added ?? request.postDataJSON().tries,
        },
      });
    }
    return route.fulfill({
      status: reply.status,
      contentType: "application/problem+json",
      json: problemBody(reply.status, "STATE_CONFLICT", reply.reason),
    });
  });
  return posted;
}

test("a run that ran out of tries can be given more by an administrator, with the number checked and sent once", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  const posted = await mockMoreTries(page, { status: 200 });
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await button(now, "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await expect(dialog).toContainText(
    "Bakery tried 2 times and stopped. It tries again up to the number you choose, then stops again if it still cannot fix this.",
  );
  const field = dialog.getByLabel("More tries");
  await expect(field).toHaveValue("2");
  await expect(dialog).toContainText("From 1 to 6.");
  await field.fill("7");
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog).toContainText("Enter a number from 1 to 6.");
  expect(posted).toHaveLength(0);
  await field.fill("3");
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog).toBeHidden();
  expect(posted).toHaveLength(1);
  expect(posted[0].body).toEqual({ tries: 3 });
  expect(posted[0].key).toBeTruthy();
});

const atLimit = { repeatKey: "fix", iterations: 3, allowed: 3, max: 5 };

async function mockLimitStop(
  page: Page,
  role: "admin" | "developer",
  scenario: Scenario = { ...STOPPED, decisions: [] },
) {
  await mockRun(page);
  await mockDelivery(page, { ...scenario, role });
  let stop: typeof atLimit | null = atLimit;
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({ json: { ...run, status: "failed", limitStop: stop } }),
  );
  return () => stop = null;
}

test("a run stopped at its repeat limit says how many more it can try and gives them", async ({ page }) => {
  const clear = await mockLimitStop(page, "admin");
  const posted = await mockMoreTries(page, { status: 200 }, clear);
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await expect(now).toContainText("Bakery stopped to ask you");
  await expect(now).toContainText(
    "It tried 3 times and 1 blocking finding remains. This workflow allows up to 5 tries, so it can try 2 more. Nothing was merged.",
  );
  await expect(now.getByRole("button")).toHaveCount(1);
  await still(page, "limit-stop");
  await button(now, "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await expect(dialog).toContainText("Bakery tried 3 times and stopped.");
  await expect(dialog).toContainText("From 1 to 2.");
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog).toBeHidden();
  expect(posted[0].body).toEqual({ tries: 2 });
  await expect(page.getByText("Bakery stopped to ask you")).toHaveCount(0);
});

test("a phase that ran out of tries is named on the line that says so (#429)", async ({ page }) => {
  const currentPhase = { number: 2, total: 3, title: "Show retries" };
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({ json: { ...run, status: "failed", currentPhase } }),
  );
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toContainText(
    "Bakery could not fix phase 2: Show retries",
  );
  await expect(nowCard(page)).toContainText("It stopped after 2 tries.");
});

test("a phase stopped at its repeat limit is named where more tries are offered (#429)", async ({ page }) => {
  const currentPhase = { number: 1, total: 2, title: "Retry uploads" };
  await mockLimitStop(page, "admin");
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({
        json: { ...run, status: "failed", limitStop: atLimit, currentPhase },
      }),
  );
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toContainText(
    "Bakery stopped to ask you about phase 1: Retry uploads",
  );
});

test("a repeat limit with nothing delivered shows only the banner and one next step", async ({ page }) => {
  await mockLimitStop(page, "admin", { checks: [] });
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  await expect(nowCard(page)).toContainText(
    "It tried 3 times. This workflow allows up to 5 tries, so it can try 2 more.",
  );
  await expect(section).not.toContainText("No check results yet");
  await expect(page.getByText("Send a message with Ask agent to try again."))
    .toHaveCount(0);
});

test("a new run is hidden while more tries are offered and back once the offer ends", async ({ page }) => {
  const clear = await mockLimitStop(page, "admin", { checks: [] });
  await mockMoreTries(page, {
    status: 409,
    reason: "run_not_stopped_by_limit",
  }, clear);
  await page.goto(`/tasks/${id}?tool=checks`);
  const startNew = page.getByRole("button", { name: "Start a new run" });
  await expect(button(nowCard(page), "Give Bakery more tries")).toBeVisible();
  await expect(startNew).toHaveCount(0);
  await button(nowCard(page), "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog).toContainText(
    "This run is no longer waiting for more tries.",
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).first()
    .click();
  await expect(dialog).toBeHidden();
  await expect(startNew).toBeVisible();
});

test("a new run stays offered when this person cannot give more tries", async ({ page }) => {
  await mockLimitStop(page, "developer", { checks: [] });
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toContainText(
    "An organization administrator can give Bakery more tries.",
  );
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
});

test("someone who cannot give tries at a repeat limit is told who can", async ({ page }) => {
  await mockLimitStop(page, "developer");
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await expect(now).toContainText(
    "An organization administrator can give Bakery more tries.",
  );
  await expect(now.getByRole("button")).toHaveCount(0);
  await still(page, "limit-stop-no-permission");
});

for (
  const [name, reply, answeredBeforeConfirm, posts] of [
    ["fewer tries are added than asked", { status: 201, added: 1 }, false, 1],
    [
      "the server says the run is no longer stopped",
      { status: 409, reason: "run_not_stopped_by_limit" },
      false,
      1,
    ],
    ["someone else answered while it was open", { status: 201 }, true, 0],
  ] as const
) {
  test("when " + name + ", the dialog stays and says so", async ({ page }) => {
    const clear = await mockLimitStop(page, "admin", { checks: [] });
    const posted = await mockMoreTries(page, reply, clear);
    await page.goto(`/tasks/${id}?tool=checks`);
    await button(nowCard(page), "Give Bakery more tries").click();
    const dialog = page.getByRole("dialog", {
      name: "Give Bakery more tries?",
    });
    if (answeredBeforeConfirm) clear();
    await dialog.getByRole("button", { name: "Give more tries" }).click();
    await expect(dialog).toContainText(
      "This run is no longer waiting for more tries. The page now shows where it is.",
    );
    await expect(page.getByText("Bakery stopped to ask you")).toHaveCount(0);
    await expect(nowCard(page)).toHaveCount(0);
    await expect(dialog).toBeVisible();
    expect(posted).toHaveLength(posts);
    await still(page, "limit-answered-elsewhere");
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toHaveCount(0);
  });
}

test("a refused allowance keeps the dialog open and says why", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  await mockMoreTries(page, {
    status: 409,
    reason: "allowance_exceeds_workflow_maximum",
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  await button(nowCard(page), "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog).toContainText(
    "Enter 6 or fewer. A run has at most 8 tries in total.",
  );
});

test("a refusal for lack of permission says who to ask and keeps the dialog", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  await mockMoreTries(page, { status: 403 });
  await page.goto(`/tasks/${id}?tool=checks`);
  await button(nowCard(page), "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog.getByTestId("delivery-more-tries-notice")).toContainText(
    "You do not have permission to give more tries. Ask an organization administrator.",
  );
  await expect(dialog).toBeVisible();
});

test("a retry after no answer sends the same idempotency key", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  const keys: (string | undefined)[] = [];
  let calls = 0;
  await page.route(`**/v1/runs/${runId}/repair-allowances`, (route) => {
    keys.push(route.request().headers()["idempotency-key"]);
    calls += 1;
    if (calls === 1) {
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        json: problemBody(500, "INTERNAL_ERROR"),
      });
    }
    return route.fulfill({
      json: { ...allowanceAnswer(), addedTries: 2 },
    });
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  await button(nowCard(page), "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog.getByTestId("delivery-more-tries-notice")).toContainText(
    "Bakery did not answer.",
  );
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog).toBeHidden();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});

test("a run no longer stopped says so and offers only Close", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, STOPPED);
  await mockMoreTries(page, {
    status: 409,
    reason: "run_not_stopped_by_limit",
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  await button(nowCard(page), "Give Bakery more tries").click();
  const dialog = page.getByRole("dialog", { name: "Give Bakery more tries?" });
  await dialog.getByRole("button", { name: "Give more tries" }).click();
  await expect(dialog.getByTestId("delivery-more-tries-notice")).toContainText(
    "This run is no longer waiting for more tries.",
  );
  await expect(dialog.getByRole("button", { name: "Give more tries" }))
    .toHaveCount(0);
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).toBeHidden();
});

test("when all 8 tries are used the card says so and offers no button for more", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, ALL_USED);
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toContainText("All 8 tries are used.");
  await expect(button(nowCard(page), "Give Bakery more tries")).toHaveCount(0);
  await expect(button(nowCard(page), "Tell Bakery what to change"))
    .toBeVisible();
});

test("someone who cannot allow more tries is told who can, and one whose role holds review:accept is offered the button", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, { ...STOPPED, role: "developer" });
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await expect(now).toContainText(
    "An organization administrator can give Bakery more tries.",
  );
  await expect(button(now, "Give Bakery more tries")).toHaveCount(0);
  await page.route(
    "**/v1/organizations/*/effective-access",
    (route) =>
      route.fulfill({
        json: {
          organizationId: MOCK_ORGANIZATION_ID,
          role: "developer",
          capabilities: ["review:accept", "run:write"],
        },
      }),
  );
  await page.reload();
  await expect(button(nowCard(page), "Give Bakery more tries")).toBeVisible();
  await expect(nowCard(page)).not.toContainText(
    "An organization administrator",
  );
});

test("a paused run draws no second Paused card in Delivery", async ({ page }) => {
  await mockRun(page);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) => route.fulfill({ json: { ...run, status: "paused" } }),
  );
  await mockDelivery(page, CLEAN);
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(page.getByTestId("delivery-section")).toBeVisible();
  await expect(nowCard(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Resume run" })).toBeVisible();
});

test("a denied read says there is no access and draws no steps", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  await page.route(`**/v1/runs/${runId}/checks*`, (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/problem+json",
      json: {
        type: "about:blank",
        title: "Not found",
        status: 404,
        code: "NOT_FOUND",
        detail: "Not found.",
        requestId: uuid(110),
        traceId: uuid(111),
        retryable: false,
      },
    }));
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  await expect(section).toContainText(
    "You don't have access to this task's outputs. Ask an administrator.",
  );
  await expect(section.getByTestId("delivery-settled")).toHaveCount(0);
  await expect(section.getByTestId("delivery-details")).toHaveCount(0);
});

test("a failed load offers Try again, and the retry shows the steps", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  let failing = true;
  await page.route(`**/v1/runs/${runId}/checks*`, (route) => {
    if (failing) {
      return route.fulfill({
        status: 500,
        contentType: "application/problem+json",
        json: {
          type: "about:blank",
          title: "Server error",
          status: 500,
          code: "INTERNAL",
          detail: "Failed.",
          requestId: uuid(112),
          traceId: uuid(113),
          retryable: false,
        },
      });
    }
    return route.fulfill({ json: page_(CLEAN.checks.map(checkRow)) });
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  await expect(section).toContainText("Delivery status could not be loaded.");
  failing = false;
  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByTestId("delivery-settled")).toBeVisible();
});

test("a run with no changes yet draws no delivery section", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, { checks: [] });
  await page.goto(`/tasks/${id}?tool=checks`);
  // The run section is drawn (its heading), and it has no Delivery part.
  await expect(page.getByRole("heading", { name: "Current run" }))
    .toBeVisible();
  await expect(page.getByTestId("delivery-section")).toHaveCount(0);
});

test("the section has no accessibility violations and fits a 390px screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockRun(page);
  await mockDelivery(page, FIXING);
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  await expect(section.getByTestId("delivery-settled")).toBeVisible();
  // Both links open, so the whole section is what is checked.
  await openLink(section, "delivery-details");
  await openLink(section, "delivery-tried");
  const results = await new AxeBuilder({ page })
    .include('[data-testid="delivery-section"]')
    .analyze();
  expect(results.violations).toEqual([]);
  expect(
    await section.evaluate((element) =>
      element.scrollWidth <= element.clientWidth
    ),
  ).toBe(true);
});

const nowCard = (page: Page) =>
  page.getByTestId("delivery-section").getByTestId("delivery-now");
const notice = (page: Page) => page.getByTestId("delivery-approval-notice");
const actions = (card: Locator) =>
  card.getByRole("button").and(
    card.locator("button:not([data-reference-trigger])"),
  );
const button = (card: Locator, name: string) =>
  card.getByRole("button", { name, exact: true });

async function openApproval(page: Page, approvals = [approvalRow()]) {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  const mock = await mockApprovals(page, approvals);
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toContainText("Ready for your approval");
  return mock;
}

test("an open approval asks for a decision with three visible answers, Approve first", async ({ page }) => {
  await openApproval(page);
  const now = nowCard(page);
  await expect(now).toContainText("Approving lets Bakery merge these changes.");
  // The headline says it is ready for approval, once; no other line repeats it.
  await expect(now).toContainText("Ready for your approval");
  await expect(now).toHaveAttribute("data-variant", "warning");
  // Beside the text the primary is first; on a phone they are stacked with it last.
  const phone = (page.viewportSize()?.width ?? 1280) <= 743;
  await expect(now.getByRole("button")).toHaveText(
    phone
      ? ["Reject", "Request changes", "Approve"]
      : ["Approve", "Request changes", "Reject"],
  );
  await expect(now.getByRole("button", { name: "More" })).toHaveCount(0);
  // The approval is the headline and its three answers: no step repeats it.
  const section = page.getByTestId("delivery-section");
  await expect(section.getByRole("list", { name: "Delivery steps" }))
    .toHaveCount(0);
  await expect(section.getByTestId("delivery-attention")).toHaveCount(0);
});

test("approving asks first, sends the version it saw once, and the card announces the result", async ({ page }) => {
  const mock = await openApproval(page);
  const now = nowCard(page);
  await button(now, "Approve").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Approve these changes?",
  });
  await expect(dialog).toContainText(
    "Bakery may then merge them. This applies to commit 91d0aa3. If the changes are updated, approval is asked again.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(mock.posted).toHaveLength(0);
  await button(now, "Approve").click();
  await button(dialog, "Approve").click();
  await expect(now).toContainText("Approved");
  await expect(now).toContainText(
    "Bakery may now merge these changes. Nothing is waiting for you.",
  );
  await expect(now).toHaveAttribute("data-variant", "success");
  expect(mock.posted).toHaveLength(1);
  expect(mock.posted[0]?.id).toBe(uuid(700));
  expect(mock.posted[0]?.body).toEqual({
    decision: "approve",
    expectedVersion: 4,
  });
  expect(mock.posted[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.locator("#delivery-now-title")).toBeFocused();
  await expect(now.getByRole("button")).toHaveCount(0);
});

test("changes need a note, which is sent as the decision's comment", async ({ page }) => {
  const mock = await openApproval(page);
  const now = nowCard(page);
  await button(now, "Request changes").click();
  const dialog = page.getByRole("dialog", { name: "Request changes" });
  // Typing goes into the note, and closing gives focus back to the button.
  await expect(dialog.getByLabel("What should change?")).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(button(now, "Request changes")).toBeFocused();
  await button(now, "Request changes").click();
  await expect(dialog).toContainText(
    "The agent gets this as its next instruction.",
  );
  await expect(dialog).toContainText(
    "Say what is wrong with these changes. The agent fixes them and Bakery checks them again.",
  );
  const send = dialog.getByRole("button", { name: "Send" });
  await expect(send).toBeDisabled();
  await dialog.getByLabel("What should change?").fill("   ");
  await expect(send).toBeDisabled();
  await dialog.getByLabel("What should change?").fill(
    "Validate the refund amount against the original charge.",
  );
  await send.click();
  await expect(now).toContainText("Changes were requested");
  await expect(now).toContainText(
    "Bakery sent the note to the agent. It will fix the changes and check again.",
  );
  expect(mock.posted).toHaveLength(1);
  expect(mock.posted[0]?.body).toEqual({
    decision: "request_changes",
    comment: "Validate the refund amount against the original charge.",
    expectedVersion: 4,
  });
});

test("rejecting asks first and says what it does", async ({ page }) => {
  const mock = await openApproval(page);
  const now = nowCard(page);
  await button(now, "Reject").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Reject these changes?",
  });
  await expect(dialog).toContainText(
    "Bakery will not merge them. The changes are kept. This cannot be undone.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(mock.posted).toHaveLength(0);
  await button(now, "Reject").click();
  await button(dialog, "Reject").click();
  await expect(now).toContainText("These changes were rejected");
  expect(mock.posted[0]?.body).toEqual({
    decision: "reject",
    expectedVersion: 4,
  });
});

test("a decision that lost to another says so under the card, moves focus to it and shows the latest state", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  const mock = await mockApprovals(page, [approvalRow()], async (route, m) => {
    // Someone else approved first.
    m.approvals = m.approvals.map((entry) => ({
      ...entry,
      status: "answered",
      decision: "approve",
      version: entry.version + 1,
    }));
    await route.fulfill({
      status: 409,
      contentType: "application/problem+json",
      json: problemBody(409, "STATE_CONFLICT"),
    });
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await button(now, "Approve").click();
  await button(
    page.getByRole("alertdialog", { name: "Approve these changes?" }),
    "Approve",
  ).click();
  await expect(notice(page)).toContainText(
    "This was already decided, or the changes were updated. The latest state is shown.",
  );
  await expect(notice(page)).toBeFocused();
  // Nothing failed: it is information, outside the card, not an error inside it.
  await expect(notice(page)).toHaveAttribute("data-variant", "neutral");
  await expect(now.getByTestId("delivery-approval-notice")).toHaveCount(0);
  expect(mock.posted).toHaveLength(1);
  await expect(now).toContainText("Approved");
  await expect(now.getByRole("button")).toHaveCount(0);
});

test("a person who may not decide is told so, the answers go away and nothing changes", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  await mockApprovals(page, [approvalRow()], (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/problem+json",
      json: problemBody(403, "AUTH_FORBIDDEN"),
    }));
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await button(now, "Approve").click();
  await button(
    page.getByRole("alertdialog", { name: "Approve these changes?" }),
    "Approve",
  ).click();
  // The form is not lost: it stays, says why, and cannot be sent again.
  const dialog = page.getByRole("alertdialog", {
    name: "Approve these changes?",
  });
  await expect(dialog.getByTestId("delivery-approval-dialog-notice"))
    .toContainText("You cannot decide this approval.");
  await expect(button(dialog, "Approve")).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(notice(page)).toContainText("You cannot decide this approval.");
  await expect(now).toContainText("Ready for your approval");
  await expect(now.getByRole("button")).toHaveCount(0);
});

test("a lost answer keeps the key, so asking again is the same decision", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  let lost = true;
  const mock = await mockApprovals(page, [approvalRow()], async (route, m) => {
    if (lost) {
      lost = false;
      return await route.abort("failed");
    }
    m.approvals = m.approvals.map((entry) => ({
      ...entry,
      status: "answered",
      decision: "approve",
      version: entry.version + 1,
    }));
    return await route.fulfill({ json: m.approvals[0] });
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  const dialog = page.getByRole("alertdialog", {
    name: "Approve these changes?",
  });
  await button(now, "Approve").click();
  await button(dialog, "Approve").click();
  // The dialog stays open and says so, so asking again is its own button.
  await expect(dialog.getByTestId("delivery-approval-dialog-notice"))
    .toContainText(
      "Bakery could not confirm that this was saved. Send it again; Bakery will not record it twice.",
    );
  await button(dialog, "Approve").click();
  await expect(now).toContainText("Approved");
  expect(mock.posted).toHaveLength(2);
  expect(mock.posted[1]?.key).toBe(mock.posted[0]?.key);
});

test("an approval asked about an earlier candidate is not shown", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  await mockApprovals(page, [approvalRow({ subjectId: uuid(999) })]);
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await expect(now).toContainText(
    "Nothing is waiting for you",
  );
  await expect(page.getByTestId("delivery-section")).not.toContainText(
    "Approval",
  );
});

const FAILURES = [
  {
    status: 500,
    code: "INTERNAL_ERROR",
    says:
      "Bakery could not confirm that this was saved. Send it again; Bakery will not record it twice.",
    sameKey: true,
  },
  {
    status: 422,
    code: "VALIDATION_FAILED",
    says: "The decision could not be sent. Try again.",
    sameKey: false,
  },
] as const;
for (const failure of FAILURES) {
  test(`a failed Request changes send (${failure.status}) keeps the form and its note`, async ({ page }) => {
    await mockRun(page);
    await mockDelivery(page, CLEAN);
    let fail = true;
    const mock = await mockApprovals(
      page,
      [approvalRow()],
      async (route, m) => {
        if (fail) {
          return await route.fulfill({
            status: failure.status,
            contentType: "application/problem+json",
            json: problemBody(failure.status, failure.code),
          });
        }
        const body = route.request().postDataJSON() as Record<string, unknown>;
        m.approvals = m.approvals.map((entry) => ({
          ...entry,
          status: "answered",
          decision: body.decision as string,
          decisionComment: (body.comment as string | undefined) ?? null,
          version: entry.version + 1,
        }));
        return await route.fulfill({ json: m.approvals[0] });
      },
    );
    await page.goto(`/tasks/${id}?tool=checks`);
    const now = nowCard(page);
    await button(now, "Request changes").click();
    const dialog = page.getByRole("dialog", { name: "Request changes" });
    const noteText = "Validate the refund amount against the original charge.";
    await dialog.getByLabel("What should change?").fill(noteText);
    await button(dialog, "Send").click();
    // The form stays, with the note, and says why where the person is looking.
    await expect(dialog.getByTestId("delivery-approval-dialog-notice"))
      .toContainText(failure.says);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("What should change?")).toHaveValue(
      noteText,
    );
    expect(mock.posted).toHaveLength(1);
    fail = false;
    await button(dialog, "Send").click();
    await expect(now).toContainText("Changes were requested");
    expect(mock.posted).toHaveLength(2);
    expect(mock.posted[1]?.body).toEqual(mock.posted[0]?.body);
    // A lost answer is the same decision again; a refusal is a new one.
    if (failure.sameKey) expect(mock.posted[1]?.key).toBe(mock.posted[0]?.key);
    else expect(mock.posted[1]?.key).not.toBe(mock.posted[0]?.key);
  });
}

test("a note over 4000 characters is refused in the form, counted as the server counts, and kept", async ({ page }) => {
  const mock = await openApproval(page);
  const now = nowCard(page);
  await button(now, "Request changes").click();
  const dialog = page.getByRole("dialog", { name: "Request changes" });
  const field = dialog.getByLabel("What should change?");
  const send = button(dialog, "Send");
  await field.fill("a".repeat(4001));
  await expect(dialog).toContainText(
    "The note can be at most 4000 characters; it is 4001 now.",
  );
  await expect(send).toBeDisabled();
  // 2001 emoji are 4002 UTF-16 units, which is what the server counts.
  await field.fill("😀".repeat(2001));
  await expect(dialog).toContainText("it is 4002 now.");
  await expect(send).toBeDisabled();
  expect(mock.posted).toHaveLength(0);
  await field.fill("a".repeat(4000));
  await expect(dialog).not.toContainText("The note can be at most");
  await expect(send).toBeEnabled();
  await send.click();
  await expect(now).toContainText("Changes were requested");
  expect((mock.posted[0]?.body.comment as string).length).toBe(4000);
});

test("a failed approvals read says it could not check, not that nothing is waiting", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, CLEAN);
  const mock = await mockApprovals(page, [approvalRow()]);
  mock.listFails = true;
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = nowCard(page);
  await expect(now).toContainText(
    "Bakery could not check whether approval is needed",
  );
  await expect(now).not.toContainText("Nothing is waiting for you");
  await expect(now).toHaveAttribute("data-variant", "warning");
  mock.listFails = false;
  await button(now, "Try again").click();
  await expect(now).toContainText("Ready for your approval");
  await expect(now.getByRole("button")).toHaveCount(3);
});

test("the card carries its approval's id, before and after a decision, so a notification lands on it", async ({ page }) => {
  const mock = await openApproval(page);
  const now = nowCard(page);
  const approvalId = approvalRow().id as string;
  await expect(now).toHaveAttribute("data-approval-id", approvalId);
  mock.approvals = mock.approvals.map((entry) => ({
    ...entry,
    status: "answered",
    decision: "reject",
    version: entry.version + 1,
  }));
  await expect(now).toContainText("These changes were rejected", {
    timeout: 15_000,
  });
  await expect(now).toHaveAttribute("data-approval-id", approvalId);
});

test("an Approve dialog closes when someone else decides, and the card shows what they decided", async ({ page }) => {
  const mock = await openApproval(page);
  const now = nowCard(page);
  await button(now, "Approve").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Approve these changes?",
  });
  await expect(dialog).toBeVisible();
  mock.approvals = mock.approvals.map((entry) => ({
    ...entry,
    status: "answered",
    decision: "reject",
    version: entry.version + 1,
  }));
  // The next read (every five seconds) finds the approval is no longer waiting.
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(now).toContainText("These changes were rejected");
  expect(mock.posted).toHaveLength(0);
});

for (const width of [320, 390, 820, 1280]) {
  test(`the card's answers fit at ${width}px and stack on a phone with Approve last`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openApproval(page);
    const section = page.getByTestId("delivery-section");
    const now = nowCard(page);
    expect(
      await section.evaluate((element) =>
        element.scrollWidth <= element.clientWidth
      ),
    ).toBe(true);
    const card = (await now.boundingBox())!;
    const names = ["Approve", "Request changes", "Reject"];
    const boxes = new Map<
      string,
      { x: number; y: number; width: number; height: number }
    >();
    for (const name of names) {
      boxes.set(name, (await button(now, name).boundingBox())!);
    }
    for (const [name, box] of boxes) {
      // Nothing is cut: every button sits inside the card.
      expect(box.x, name).toBeGreaterThanOrEqual(card.x - 1);
      expect(box.x + box.width, name).toBeLessThanOrEqual(
        card.x + card.width + 1,
      );
      expect(box.height, name).toBeGreaterThanOrEqual(44 - 1);
    }
    const approve = boxes.get("Approve")!;
    const changes = boxes.get("Request changes")!;
    const reject = boxes.get("Reject")!;
    if (width <= 743) {
      // Stacked, one under the other, equally wide, the primary last.
      expect(reject.y).toBeLessThan(changes.y);
      expect(changes.y).toBeLessThan(approve.y);
      expect(Math.abs(reject.width - approve.width)).toBeLessThan(2);
      expect(Math.abs(changes.width - approve.width)).toBeLessThan(2);
      // They span the banner, under the icon as well as the text, the way
      // "Tell Bakery what to change" does in the other headlines.
      for (const [name, box] of boxes) {
        expect(box.width, name).toBeGreaterThan(card.width - 40);
        expect(box.x - card.x, name).toBeLessThan(24);
      }
      // Grouping the answers must not move the heading or the text: the
      // heading-to-text gap is the one the Approved card (no answers) has.
      const headingToText = async (body: string) => {
        const heading = (await page.locator("#delivery-now-title")
          .boundingBox())!;
        const line = (await now.getByText(body).boundingBox())!;
        return line.y - (heading.y + heading.height);
      };
      const waitingGap = await headingToText(
        "Approving lets Bakery merge these changes.",
      );
      await button(now, "Approve").click();
      await button(page.getByRole("alertdialog"), "Approve").click();
      await expect(now).toContainText("Approved");
      const approvedGap = await headingToText(
        "Bakery may now merge these changes. Nothing is waiting for you.",
      );
      expect(
        Math.abs(waitingGap - approvedGap),
        "heading-to-text gap is the same with and without answers",
      ).toBeLessThan(1.5);
    } else {
      expect(approve.x).toBeLessThan(changes.x);
      expect(changes.x).toBeLessThan(reject.x);
    }
  });
}

test("the approval card and its dialogs have no accessibility violations and fit a 390px screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApproval(page);
  const section = page.getByTestId("delivery-section");
  const scan = async (selector: string) => {
    await transitionsFinished(page);
    const results = await new AxeBuilder({ page }).include(selector).analyze();
    expect(results.violations).toEqual([]);
  };
  await scan('[data-testid="delivery-section"]');
  expect(
    await section.evaluate((element) =>
      element.scrollWidth <= element.clientWidth
    ),
  ).toBe(true);
  const now = nowCard(page);
  await button(now, "Approve").click();
  await scan('[data-slot="dialog-content"]');
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" })
    .click();
  await button(now, "Request changes").click();
  await scan('[data-slot="dialog-content"]');
});

// Evidence stills for the PR description (desktop and phone, light and dark), only
// when BAKERY_STILLS_DIR is set.
const STILLS = process.env.BAKERY_EVIDENCE_DIR ??
  process.env.BAKERY_STILLS_DIR;
for (
  const [name, scenario] of [["clean", CLEAN], ["fixing", FIXING], [
    "stopped",
    STOPPED,
  ]] as const
) {
  for (
    const [width, height, label] of [[1280, 1800, "desktop"], [
      390,
      2200,
      "phone",
    ]] as const
  ) {
    for (const scheme of ["light", "dark"] as const) {
      test(`still: ${name} ${label} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await mockRun(page);
        await mockDelivery(page, scenario);
        await page.goto(`/tasks/${id}?tool=checks`);
        const section = page.getByTestId("delivery-section");
        await expect(section.getByTestId("delivery-now")).toBeVisible();
        await section.scrollIntoViewIfNeeded();
        await section.screenshot({
          path: `${STILLS}/delivery-${name}-${label}-${scheme}.png`,
        });
      });
    }
  }
}

// Stills of the approval step: the card waiting, each dialog, the outcomes.
const APPROVAL_STILLS = [
  "approval",
  "approval-approve",
  "approval-changes",
  "approval-reject",
  "approval-approved",
  "approval-conflict",
  "approval-refused",
  "approval-retry",
  "approval-unavailable",
] as const;
for (const name of APPROVAL_STILLS) {
  for (
    const [width, height, label] of [[1280, 1800, "desktop"], [
      390,
      2200,
      "phone",
    ]] as const
  ) {
    for (const scheme of ["light", "dark"] as const) {
      test(`still: ${name} ${label} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await mockRun(page);
        await mockDelivery(page, CLEAN);
        const conflict = name === "approval-conflict";
        const mock = await mockApprovals(
          page,
          [approvalRow()],
          conflict
            ? async (route, m) => {
              m.approvals = m.approvals.map((entry) => ({
                ...entry,
                status: "answered",
                decision: "approve",
                version: entry.version + 1,
              }));
              await route.fulfill({
                status: 409,
                contentType: "application/problem+json",
                json: problemBody(409, "STATE_CONFLICT"),
              });
            }
            : name === "approval-refused"
            ? (route) =>
              route.fulfill({
                status: 403,
                contentType: "application/problem+json",
                json: problemBody(403, "AUTH_FORBIDDEN"),
              })
            : name === "approval-retry"
            ? (route) =>
              route.fulfill({
                status: 500,
                contentType: "application/problem+json",
                json: problemBody(500, "INTERNAL_ERROR"),
              })
            : undefined,
        );
        const unavailable = name === "approval-unavailable";
        if (unavailable) mock.listFails = true;
        await page.goto(`/tasks/${id}?tool=checks`);
        const section = page.getByTestId("delivery-section");
        const now = section.getByTestId("delivery-now");
        await expect(now).toContainText(
          unavailable
            ? "Bakery could not check whether approval is needed"
            : "Ready for your approval",
        );
        // A dialog is pictured alone: the page behind it is not what changed.
        const dialogPicture = async () => {
          await page.locator('[data-slot="dialog-content"]').screenshot({
            path: `${STILLS}/delivery-${name}-${label}-${scheme}.png`,
          });
        };
        if (name === "approval-approve") {
          await button(now, "Approve").click();
          await expect(page.getByRole("alertdialog")).toBeVisible();
          return await dialogPicture();
        }
        if (name === "approval-changes") {
          await button(now, "Request changes").click();
          await page.getByLabel("What should change?").fill(
            "Validate the refund amount against the original charge.",
          );
          await expect(page.locator('[data-slot="dialog-content"]'))
            .toBeVisible();
          return await dialogPicture();
        }
        if (name === "approval-reject") {
          await button(now, "Reject").click();
          await expect(page.getByRole("alertdialog")).toBeVisible();
          return await dialogPicture();
        }
        if (name === "approval-retry") {
          // A send that failed keeps the form, the note and says why in it.
          await button(now, "Request changes").click();
          await page.getByLabel("What should change?").fill(
            "Validate the refund amount against the original charge.",
          );
          await button(page.locator('[data-slot="dialog-content"]'), "Send")
            .click();
          await expect(page.getByTestId("delivery-approval-dialog-notice"))
            .toBeVisible();
          return await dialogPicture();
        }
        if (
          name === "approval-approved" || conflict ||
          name === "approval-refused"
        ) {
          await button(now, "Approve").click();
          await button(page.getByRole("alertdialog"), "Approve").click();
          if (name === "approval-refused") {
            // The dialog explains first; closing it leaves the card without answers.
            await expect(page.getByTestId("delivery-approval-dialog-notice"))
              .toBeVisible();
            await page.getByRole("alertdialog")
              .getByRole("button", { name: "Cancel" }).click();
            await expect(notice(page)).toBeVisible();
          } else {
            await expect(now).toContainText("Approved");
          }
        }
        await section.scrollIntoViewIfNeeded();
        await section.screenshot({
          path: `${STILLS}/delivery-${name}-${label}-${scheme}.png`,
        });
      });
    }
  }
}

// ---- the "After approval" group: pull request, merge, and the badge that ends
// the trace (design-ux's #57 "after approval" design, accepted 2026-11-16).

const approvedRow = () =>
  approvalRow({
    status: "answered",
    decision: "approve",
    decidedBy: uuid(1),
    decidedAt: at(6),
  });

/** The pull request, once approved, is one link on the settled line. */
const pullRequestLine = (page: Page) =>
  page.getByTestId("delivery-pull-request-line");

/** The merge sentence and commit live in Details; a closed link keeps them in the page. */
const mergeStep = (page: Page) => page.getByTestId("delivery-details");

async function openApproved(page: Page, scenario: Scenario) {
  await mockRun(page);
  await mockDelivery(page, { ...CLEAN, ...scenario });
  await mockApprovals(page, [approvedRow()]);
  await stubSidePanel(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toBeVisible();
}

test("before approval no pull request line and no merge sentence are drawn", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
  });
  await stubSidePanel(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  // A clean candidate with no approval asked: the trace ends at review, so
  // nothing about a pull request stands yet.
  await expect(nowCard(page)).toBeVisible();
  await expect(pullRequestLine(page)).toHaveCount(0);
  await expect(mergeStep(page)).not.toContainText("Not merged yet.");
  await expect(page.getByTestId("delivery-outcome-badge")).toHaveCount(0);
});

test("an approved run with a pull request open links to it from the settled line", async ({ page }) => {
  await openApproved(page, { pullRequests: [pullRequestRow(482)] });
  // The line reads "Pull request #482" and the number is the reference link.
  await expect(pullRequestLine(page)).toContainText("Pull request #482");
  const link = pullRequestLine(page).getByRole("link", { name: /#482/ });
  await expect(link).toHaveAttribute("href", "https://github.com/o/r/pull/482");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(mergeStep(page)).toContainText("Not merged yet.");
  // Said once: the "Release" note and the outcome badge are gone.
  await expect(page.getByTestId("delivery-section")).not.toContainText(
    "Releases are not tracked in Bakery yet.",
  );
  await expect(page.getByTestId("delivery-outcome-badge")).toHaveCount(0);
});

test("a recorded merge commit is said as Merged as <sha>, confirmed by GitHub, and Copy copies all of it", async ({ page }) => {
  await page.addInitScript(() => {
    (globalThis as unknown as { copied: string[] }).copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          (globalThis as unknown as { copied: string[] }).copied.push(text);
          return Promise.resolve();
        },
      },
    });
  });
  await openApproved(page, {
    pullRequests: [
      pullRequestRow(482, { status: "merged", mergedSha: sha("9") }),
    ],
  });
  await expect(mergeStep(page)).toContainText(
    `Merged as ${sha("9").slice(0, 7)}, confirmed by GitHub.`,
  );
  await openLink(page.getByTestId("delivery-section"), "delivery-details");
  await button(mergeStep(page), "Copy").click();
  await expect(button(mergeStep(page), "Copied")).toBeVisible();
  await expect.poll(() =>
    page.evaluate(() => (globalThis as unknown as { copied: string[] }).copied)
  ).toEqual([sha("9")]);
});

test("a pull request closed without merging is never called merged", async ({ page }) => {
  await openApproved(page, {
    pullRequests: [pullRequestRow(482, { status: "closed" })],
  });
  await expect(mergeStep(page)).toContainText("Not merged.");
  await expect(mergeStep(page)).not.toContainText("Merged as");
  await expect(pullRequestLine(page)).toContainText("Pull request #482");
});

test("with no pull request Bakery draws none and says it cannot tell whether the work merged", async ({ page }) => {
  await openApproved(page, {});
  await expect(mergeStep(page)).toContainText(
    "Bakery cannot tell whether these changes were merged.",
  );
  await expect(pullRequestLine(page)).toHaveCount(0);
});

test("this run's pull request wins, and the task's others open in place, newest first", async ({ page }) => {
  await openApproved(page, {
    pullRequests: [
      pullRequestRow(480, {
        createdAt: "2026-01-01T00:00:01.000Z",
        status: "closed",
      }),
      pullRequestRow(481, {
        createdAt: "2026-01-01T00:00:02.000Z",
        status: "merged",
        mergedSha: sha("9"),
      }),
      pullRequestRow(482),
    ],
  });
  await expect(pullRequestLine(page)).toContainText("Pull request #482");
  await openLink(page.getByTestId("delivery-section"), "delivery-details");
  const earlier = page.getByTestId("delivery-earlier-pull-requests");
  // A count the person can open, and nothing listed until they do.
  const control = earlier.getByText("and 2 earlier", { exact: true });
  await expect(control).toBeVisible();
  // A native disclosure: closed, so the rows are neither read nor reached.
  await expect(earlier).not.toHaveAttribute("open");
  const rows = earlier.getByRole("listitem");
  await expect(rows).toHaveCount(0);
  await earlier.locator("summary").click();
  await expect(earlier).toHaveAttribute("open", "");
  await expect(rows).toHaveCount(2);
  // Newest first: #481 before #480, each with its status and its own link.
  await expect(rows.nth(0)).toContainText("#481");
  await expect(rows.nth(0)).toContainText("Merged");
  await expect(rows.nth(1)).toContainText("#480");
  await expect(rows.nth(1)).toContainText("Closed");
  await expect(rows.nth(1).getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/o/r/pull/480",
  );
  // Pressing it again closes the list.
  await earlier.locator("summary").click();
  await expect(earlier).not.toHaveAttribute("open");
  await expect(rows).toHaveCount(0);
});

test("the settled line and Details after approval have no accessibility violations and fit a 390px screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApproved(page, {
    pullRequests: [
      pullRequestRow(482, { status: "merged", mergedSha: sha("9") }),
    ],
  });
  const section = page.getByTestId("delivery-section");
  await openLink(section, "delivery-details");
  const overflow = await section.evaluate((node) =>
    node.scrollWidth - node.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).include(
    '[data-testid="delivery-section"]',
  ).analyze();
  expect(results.violations).toEqual([]);
});

// ---- stills for design-ux's and QA's review of the after-approval group
// (BAKERY_STILLS_DIR; nothing is written otherwise)

const AFTER_APPROVAL_STILLS = [
  ["pull-request-open", { pullRequests: [pullRequestRow(482)] }],
  [
    "merged",
    {
      pullRequests: [
        pullRequestRow(482, { status: "merged", mergedSha: sha("9") }),
      ],
    },
  ],
  ["closed", { pullRequests: [pullRequestRow(482, { status: "closed" })] }],
  ["nothing-known", {}],
] as const;

for (const [name, scenario] of AFTER_APPROVAL_STILLS) {
  test(`still: after approval, ${name}`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    test.setTimeout(laneBudgetMs(120_000));
    for (const scheme of ["light", "dark"] as const) {
      for (
        const [size, width, height] of [["1440", 1440, 900], [
          "390",
          390,
          844,
        ]] as const
      ) {
        const fresh = await page.context().newPage();
        await fresh.emulateMedia({ colorScheme: scheme });
        await fresh.setViewportSize({ width, height });
        await mockRun(fresh);
        await mockDelivery(fresh, { ...CLEAN, ...scenario });
        await mockApprovals(fresh, [approvedRow()]);
        await fresh.goto(`/tasks/${id}`);
        await expect(fresh.getByTestId("delivery-now")).toBeVisible();
        // The section is framed whole, with Details open so the merge sentence
        // and commit are in the shot.
        await openLink(
          fresh.getByTestId("delivery-section"),
          "delivery-details",
        );
        await fresh.getByTestId("delivery-section").scrollIntoViewIfNeeded();
        await fresh.screenshot({
          path: `${STILLS}/after-approval-${name}-${size}-${scheme}.png`,
          animations: "disabled",
        });
        await fresh.close();
      }
    }
  });
}

test("still: the task's other pull requests, closed and opened", async ({ page }) => {
  test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
  test.setTimeout(laneBudgetMs(120_000));
  const earlier = [
    pullRequestRow(480, {
      createdAt: "2026-01-01T00:00:01.000Z",
      status: "closed",
    }),
    pullRequestRow(481, {
      createdAt: "2026-01-01T00:00:02.000Z",
      status: "merged",
      mergedSha: sha("9"),
    }),
    pullRequestRow(482),
  ];
  for (
    const [size, width, height] of [["1440", 1440, 900], [
      "390",
      390,
      844,
    ]] as const
  ) {
    const fresh = await page.context().newPage();
    await fresh.setViewportSize({ width, height });
    await mockRun(fresh);
    await mockDelivery(fresh, { ...CLEAN, pullRequests: earlier });
    await mockApprovals(fresh, [approvedRow()]);
    await fresh.goto(`/tasks/${id}`);
    await openLink(fresh.getByTestId("delivery-section"), "delivery-details");
    const disclosure = fresh.getByTestId("delivery-earlier-pull-requests");
    await expect(disclosure).toBeVisible();
    // Closed first, then opened, both framed on the step that carries them.
    for (const scheme of ["light", "dark"] as const) {
      await fresh.emulateMedia({ colorScheme: scheme });
      await disclosure.scrollIntoViewIfNeeded();
      await fresh.screenshot({
        path: `${STILLS}/after-approval-earlier-closed-${size}-${scheme}.png`,
        animations: "disabled",
      });
      await disclosure.locator("summary").click();
      await expect(disclosure.getByRole("listitem").first()).toBeVisible();
      await fresh.screenshot({
        path: `${STILLS}/after-approval-earlier-open-${size}-${scheme}.png`,
        animations: "disabled",
      });
      await disclosure.locator("summary").click();
    }
    await fresh.close();
  }
});

// ---- merging from Bakery (#57).

type Merged = { merges: Array<Record<string, unknown>>; reconciles: number };

/** Opens an approved candidate whose pull request and attempts the test owns. */
async function openMerge(
  page: Page,
  scenario: Scenario,
  answers: {
    merge?: (route: Route) => Promise<void> | void;
    reconcile?: (route: Route) => Promise<void> | void;
    /** Registered after the run mocks, so these answers win. */
    stub?: (page: Page) => Promise<void>;
  } = {},
): Promise<Merged> {
  const seen: Merged = { merges: [], reconciles: 0 };
  await mockRun(page);
  await mockDelivery(page, scenario);
  await answers.stub?.(page);
  await mockApprovals(page, [approvedRow()]);
  await stubSidePanel(page);
  // Queuing a merge is a POST to the queue; the list above is a GET.
  await page.route("**/v1/merge-entries", async (route) => {
    if (route.request().method() !== "POST") return await route.fallback();
    seen.merges.push(route.request().postDataJSON() as Record<string, unknown>);
    if (answers.merge) return await answers.merge(route);
    await route.fulfill({ json: mergeEntryRow("queued") });
  });
  await page.route("**/v1/merge-attempts/reconcile", async (route) => {
    seen.reconciles += 1;
    if (answers.reconcile) return await answers.reconcile(route);
    await route.fulfill({ json: { reconciled: 0, merged: 0, refused: 0 } });
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toBeVisible();
  return seen;
}

test("a confirmation opens on Cancel past a read-only field and a field that cannot take focus", async ({ page }) => {
  await openMerge(page, { ...CLEAN, pullRequests: [pullRequestRow(482)] });
  const now = nowCard(page);
  await button(now, "Merge").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Merge pull request #482?",
  });
  await button(dialog, "Cancel").click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const element = document.querySelector('[data-slot="dialog-content"]');
      if (element === null) return;
      observer.disconnect();
      const hidden = document.createElement("input");
      hidden.hidden = true;
      const readOnly = document.createElement("input");
      readOnly.readOnly = true;
      element.prepend(readOnly, hidden);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await button(now, "Merge").click();
  await expect(button(dialog, "Cancel")).toBeFocused();
});

test("an approved candidate at the reviewed head offers Merge, asks first, and queues the candidate it saw once", async ({ page }) => {
  const scenario: Scenario = { ...CLEAN, pullRequests: [pullRequestRow(482)] };
  const seen = await openMerge(page, scenario, {
    merge: async (route) => {
      // The server queues the merge; the next reads say so.
      scenario.mergeEntries = [mergeEntryRow("queued")];
      await route.fulfill({ json: mergeEntryRow("queued") });
    },
  });
  const now = nowCard(page);
  await expect(now).toContainText("Ready to merge");
  await expect(now).toContainText(
    "Checks and the review passed for commit 91d0aa3, and it was approved.",
  );
  await button(now, "Merge").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Merge pull request #482?",
  });
  await expect(dialog).toContainText(
    "Bakery merges commit 91d0aa3 exactly, as a squash merge.",
  );
  await expect(dialog).toContainText("A merge cannot be undone from Bakery.");
  await expect(button(dialog, "Cancel")).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(seen.merges).toHaveLength(0);
  await button(now, "Merge").click();
  await button(dialog, "Merge").click();
  // The card becomes the queue's: Bakery checks, then merges, and the person
  // has nothing to do. Focus goes to its title so the change is announced.
  await expect(now).toContainText("Checking before the merge");
  await expect(now.getByRole("button")).toHaveCount(0);
  await expect(mergeStep(page)).toContainText(
    "About to check that nothing changed since the review.",
  );
  expect(seen.merges).toHaveLength(1);
  // The page names the exact head and base it read, the branch, and the run,
  // rules, review and checks behind them. It never chooses any of them.
  expect(seen.merges[0]).toEqual({
    pullRequestId: uuid(600 + 482),
    repositoryId: uuid(13),
    targetBranch: "main",
    expectedHeadSha: NEW,
    expectedBaseSha: BASE,
    runId,
    policyDigest: sha("c"),
    reviewCycleId: reviewId,
    checkRunIds: [uuid(100), uuid(101)],
  });
  await expect(page.locator("#delivery-now-title")).toBeFocused();
});

for (
  const [status, sentence] of [
    ["queued", "About to check that nothing changed since the review."],
    ["validating", "Checking that nothing changed since the review."],
    ["merging", "Merging into main."],
  ] as const
) {
  test(`a ${status} merge is one card with nothing to press, and only the Merge step's sentence says where it is`, async ({ page }) => {
    const seen = await openMerge(page, {
      ...CLEAN,
      pullRequests: [pullRequestRow(482)],
      mergeEntries: [mergeEntryRow(status)],
    });
    const now = nowCard(page);
    await expect(now).toContainText("Checking before the merge");
    await expect(now).toContainText(
      "Bakery is checking that nothing changed since the review, then it merges. Nothing for you to do.",
    );
    await expect(now.getByRole("button")).toHaveCount(0);
    await expect(mergeStep(page)).toContainText(sentence);
    // A reload, or another person looking, sees the same.
    await page.reload();
    await expect(nowCard(page)).toContainText("Checking before the merge");
    expect(seen.merges).toHaveLength(0);
  });
}

test("a merging entry whose newest attempt is unknown is the unknown card with Check again", async ({ page }) => {
  await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    mergeEntries: [mergeEntryRow("merging")],
    mergeAttempts: [mergeAttemptRow("unknown")],
  });
  const now = nowCard(page);
  await expect(now).toContainText("Bakery does not know whether this merged");
  await expect(button(now, "Check again")).toBeVisible();
  await expect(actions(now)).toHaveCount(1);
});

for (
  const [reason, title, text, action, mayMerge] of [
    [
      "head_moved",
      "Not merged: the pull request changed",
      "Bakery merges only what was checked.",
      null,
      true,
    ],
    [
      "base_moved",
      "Not merged: main changed",
      "main got new commits after the checks ran, and Bakery merges only what was checked. Checks and the review need to pass again on top of main.",
      null,
      true,
    ],
    [
      "evidence_changed",
      "Not merged: the review or the rules changed",
      "What was checked no longer matches. The repository's rules or the review changed after the merge was asked for. Checks and the review need to pass again.",
      null,
      true,
    ],
    [
      "checks_not_passed",
      "Not merged: a check no longer passes",
      "GitHub reports a required check that has not passed for commit 91d0aa3. Open the pull request to see which one.",
      "Open on GitHub",
      true,
    ],
    [
      "not_open",
      "Not merged: the pull request is closed",
      "It was closed on GitHub before Bakery could merge it. Nothing was merged.",
      "Open on GitHub",
      true,
    ],
    [
      "not_permitted",
      "Not merged: permission was removed",
      "The person who asked for this merge can no longer merge in this repository. Someone who can merge can start it again.",
      "Merge again",
      true,
    ],
    [
      "not_permitted",
      "Not merged: permission was removed",
      "Someone who can merge can start it again.",
      null,
      false,
    ],
    [
      "unavailable",
      "Not merged: Bakery could not finish",
      "Bakery could not reach GitHub after several tries, so it stopped. Nothing was merged.",
      "Merge again",
      true,
    ],
    [
      null,
      "Bakery did not merge this",
      "The merge was stopped and Bakery was not told why. Open the pull request to check it.",
      "Open on GitHub",
      true,
    ],
  ] as const
) {
  test(`a merge stopped for ${reason}${mayMerge ? "" : " by a reader who may not merge"} says so, with ${action ?? "no button"}`, async ({ page }) => {
    await openMerge(page, {
      ...CLEAN,
      pullRequests: [pullRequestRow(482, { mayMerge })],
      mergeEntries: [stoppedEntry(reason)],
    });
    const now = nowCard(page);
    await expect(now).toContainText(title);
    await expect(now).toContainText(text);
    await expect(mergeStep(page)).toContainText("Bakery did not merge.");
    const buttons = actions(now);
    const links = now.getByRole("link", { name: /Open on GitHub/ });
    await expect(buttons).toHaveCount(action === "Merge again" ? 1 : 0);
    await expect(links).toHaveCount(action === "Open on GitHub" ? 1 : 0);
    if (action === "Merge again") {
      await expect(button(now, "Merge again")).toBeVisible();
    }
    if (action === "Open on GitHub") {
      await expect(links).toHaveAttribute(
        "href",
        "https://github.com/o/r/pull/482",
      );
    }
  });
}

test("Merge again opens the same confirmation as Merge and queues the same candidate", async ({ page }) => {
  const seen = await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    mergeEntries: [stoppedEntry("unavailable")],
  });
  await button(nowCard(page), "Merge again").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Merge pull request #482?",
  });
  await expect(dialog).toContainText(
    "Bakery merges commit 91d0aa3 exactly, as a squash merge.",
  );
  await button(dialog, "Merge").click();
  await expect.poll(() => seen.merges.length).toBe(1);
  expect(seen.merges[0]?.expectedHeadSha).toBe(NEW);
});

test("a merge GitHub did not make brings the Ready card back with the notice and Merge", async ({ page }) => {
  await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    mergeEntries: [stoppedEntry("not_merged")],
  });
  const now = nowCard(page);
  await expect(now).toContainText("Ready to merge");
  await expect(page.getByTestId("delivery-merge-notice")).toContainText(
    "GitHub did not merge it. You can merge again.",
  );
  await expect(button(now, "Merge")).toBeVisible();
});

test("a stopped merge stops showing when the pull request's head changes", async ({ page }) => {
  await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482, { headSha: OLD })],
    mergeEntries: [stoppedEntry("checks_not_passed")],
  });
  const now = nowCard(page);
  await expect(now).toContainText("Not merged: the pull request changed");
  await expect(now).toContainText("now ends at 4be19c2");
  await expect(actions(now)).toHaveCount(0);
});

test("someone who may not merge is told so and is offered no button", async ({ page }) => {
  await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482, { mayMerge: false })],
  });
  const now = nowCard(page);
  await expect(now).toContainText("Ready to merge");
  await expect(now).toContainText(
    "Someone who can merge in this repository can do it here.",
  );
  await expect(now.getByRole("button")).toHaveCount(0);
});

test("an attempt whose outcome is unknown says so after a reload, offers only Check again, and never Merge", async ({ page }) => {
  const scenario: Scenario = {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    mergeAttempts: [mergeAttemptRow("unknown")],
  };
  const seen = await openMerge(page, scenario);
  const now = nowCard(page);
  await expect(now).toContainText("Bakery does not know whether this merged");
  await expect(now).toContainText(
    "Checking again never sends a second merge.",
  );
  await expect(button(now, "Check again")).toBeVisible();
  await expect(now.getByRole("button", { name: "Merge", exact: true }))
    .toHaveCount(0);
  await expect(mergeStep(page)).toContainText(
    "Bakery cannot tell whether these changes were merged.",
  );
  // A reload shows the same: the answer is read, not remembered by the page.
  await page.reload();
  await expect(nowCard(page)).toContainText(
    "Bakery does not know whether this merged",
  );
  expect(seen.merges).toHaveLength(0);
});

test("Check again settles an unknown merge by reading GitHub and never sends a merge", async ({ page }) => {
  const scenario: Scenario = {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    mergeAttempts: [mergeAttemptRow("unknown")],
  };
  const seen = await openMerge(page, scenario, {
    reconcile: async (route) => {
      scenario.mergeAttempts = [mergeAttemptRow("refused")];
      await route.fulfill({ json: { reconciled: 1, merged: 0, refused: 1 } });
    },
  });
  const now = nowCard(page);
  await button(now, "Check again").click();
  await expect(now).toContainText("GitHub refused the merge");
  await expect(page.getByTestId("delivery-merge-notice")).toContainText(
    "GitHub did not merge it. You can merge again.",
  );
  expect(seen.reconciles).toBe(1);
  expect(seen.merges).toHaveLength(0);
});

test("Check again that cannot reach GitHub keeps the outcome unknown and says so", async ({ page }) => {
  await openMerge(
    page,
    {
      ...CLEAN,
      pullRequests: [pullRequestRow(482)],
      mergeAttempts: [mergeAttemptRow("unknown")],
    },
    {
      reconcile: (route) =>
        route.fulfill({
          status: 502,
          contentType: "application/problem+json",
          json: problemBody(502, "PROVIDER_UNAVAILABLE"),
        }),
    },
  );
  const now = nowCard(page);
  await button(now, "Check again").click();
  await expect(page.getByTestId("delivery-merge-notice")).toContainText(
    "GitHub could not be reached. The outcome is still unknown.",
  );
  await expect(now).toContainText("Bakery does not know whether this merged");
});

test("a refused merge says so, links to GitHub and offers Merge as a secondary action", async ({ page }) => {
  await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    mergeAttempts: [mergeAttemptRow("refused")],
  });
  const now = nowCard(page);
  await expect(now).toContainText("GitHub refused the merge");
  await expect(mergeStep(page)).toContainText("GitHub refused the merge.");
  await expect(now.getByRole("link", { name: /Open on GitHub/ }))
    .toHaveAttribute("href", "https://github.com/o/r/pull/482");
  await expect(button(now, "Merge")).toBeVisible();
});

test("a pull request that moved after the approval is not offered to merge, and says which commits", async ({ page }) => {
  await openMerge(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482, { headSha: OLD })],
  });
  const now = nowCard(page);
  // Nothing was tried, so the title says what changed, not that a merge failed.
  await expect(now).toContainText(
    "The pull request changed since it was approved",
  );
  await expect(now).toContainText("Commit 91d0aa3 was approved");
  await expect(now).toContainText("now ends at 4be19c2");
  await expect(actions(now)).toHaveCount(0);
  // The results, review and approval are marked as being for the older commit,
  // not shown as green for the commit the pull request no longer ends at.
  const section = page.getByTestId("delivery-section");
  // One notice, not two: the warning card says it, and no second banner or
  // "Older commit" chip repeats it.
  await expect(section.getByTestId("delivery-out-of-date")).toHaveCount(0);
  await expect(section.getByText(/^Older commit [0-9a-f]{7}$/)).toHaveCount(0);
  await expect(now).toContainText(
    "The results below are for the older commit and no longer count.",
  );
  await expect(now).toContainText(
    "Checks and the review need to pass for 4be19c2, and it needs approving again, before it can merge.",
  );
  // The earlier results are kept, labelled, inside Details.
  const details = await openLink(section, "delivery-details");
  await expect(details).toContainText("Earlier results, for commit 91d0aa3");
  // Nothing is re-running: the page must not say the results are running again.
  await expect(section).not.toContainText("Running again");
});

for (
  const [name, status, code, reason, says, above] of [
    [
      "the pull request changed under it",
      412,
      "PRECONDITION_FAILED",
      "head_moved",
      "The pull request changed just now. The latest is shown.",
      false,
    ],
    [
      "the review changed under it",
      412,
      "PRECONDITION_FAILED",
      "review_evidence_stale",
      "The pull request changed just now. The latest is shown.",
      false,
    ],
    [
      "another change is merging into the branch",
      409,
      "STATE_CONFLICT",
      "target_merge_in_progress",
      "Another change is merging into main right now. Nothing was started. Try again in a moment.",
      true,
    ],
    [
      "the branch changed",
      412,
      "PRECONDITION_FAILED",
      "base_moved",
      "main changed just now. The latest is shown.",
      true,
    ],
    [
      "the pull request is no longer open",
      409,
      "STATE_CONFLICT",
      "pull_request_not_open",
      "This pull request is no longer open. Nothing was merged.",
      true,
    ],
    [
      "the review has blocking findings",
      409,
      "STATE_CONFLICT",
      "review_findings_blocking",
      "The review has findings that block the merge.",
      true,
    ],
    [
      "a required check has not passed",
      409,
      "STATE_CONFLICT",
      "checks_not_passed",
      "A required check has not passed for commit 91d0aa3.",
      true,
    ],
    [
      "a required check has no result",
      412,
      "PRECONDITION_FAILED",
      "check_runs_missing",
      "A required check has not passed for commit 91d0aa3.",
      true,
    ],
    [
      "this person may not merge",
      403,
      "AUTH_FORBIDDEN",
      undefined,
      "Someone who can merge in this repository can do it here.",
      false,
    ],
    [
      "the pull request is gone",
      404,
      "RESOURCE_NOT_FOUND",
      undefined,
      "The merge was not started. Nothing changed. Try again.",
      false,
    ],
    [
      "of a conflict the page has no words for",
      409,
      "STATE_CONFLICT",
      "something_new",
      "The merge was not started. Nothing changed. Try again.",
      false,
    ],
  ] as const
) {
  test(`a merge refused because ${name} says so once, ${above ? "above" : "in"} the card, and starts nothing`, async ({ page }) => {
    const seen = await openMerge(
      page,
      { ...CLEAN, pullRequests: [pullRequestRow(482)] },
      {
        merge: (route) =>
          route.fulfill({
            status,
            contentType: "application/problem+json",
            json: problemBody(status, code, reason),
          }),
      },
    );
    const now = nowCard(page);
    await button(now, "Merge").click();
    await button(
      page.getByRole("alertdialog", { name: "Merge pull request #482?" }),
      "Merge",
    ).click();
    const notice = page.getByTestId("delivery-merge-notice");
    await expect(notice).toContainText(says);
    await expect(notice).not.toContainText("did not get an answer");
    // The dialog closes with the answer, and nothing was started.
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect(seen.merges).toHaveLength(1);
    if (above) {
      // A refusal that started nothing is told before the card it leaves as it was.
      const before = await notice.evaluate((element, card) =>
        Boolean(
          element.compareDocumentPosition(
            document.querySelector(`[data-testid="${card}"]`)!,
          ) & Node.DOCUMENT_POSITION_FOLLOWING,
        ), "delivery-now");
      expect(before).toBe(true);
    }
  });
}

for (
  const [name, recorded, lands, noticeStays] of [
    [
      "an unsettled attempt",
      "unknown",
      "Bakery does not know whether this merged",
      false,
    ],
    ["a refused attempt", "refused", "GitHub refused the merge", true],
    ["no attempt at all", null, "Ready to merge", true],
  ] as const
) {
  test(`a merge whose answer never arrived reads back ${name}, and never says nothing changed`, async ({ page }) => {
    const scenario: Scenario = {
      ...CLEAN,
      pullRequests: [pullRequestRow(482)],
    };
    const seen = await openMerge(page, scenario, {
      merge: async (route) => {
        // The answer was lost on the way back; the server may have recorded
        // an attempt.
        if (recorded !== null) {
          scenario.mergeAttempts = [mergeAttemptRow(recorded)];
        }
        await route.fulfill({
          status: 503,
          contentType: "application/problem+json",
          json: problemBody(503, "UNAVAILABLE"),
        });
      },
    });
    const now = nowCard(page);
    await button(now, "Merge").click();
    await button(page.getByRole("alertdialog"), "Merge").click();
    // What it recorded is what the card says now.
    await expect(now).toContainText(lands);
    const notice = page.getByTestId("delivery-merge-notice");
    if (noticeStays) {
      await expect(notice).toContainText(
        recorded === null
          ? "Bakery did not get an answer and has no record of a merge attempt. Open the pull request on GitHub to see whether it merged before you merge again."
          : "Bakery did not get an answer, so the merge may or may not have started.",
      );
      await expect(notice).not.toContainText("Nothing changed");
      if (recorded === null) {
        // Above the card, where it is read first.
        const above = await notice.evaluate((element, card) =>
          Boolean(
            element.compareDocumentPosition(
              document.querySelector(`[data-testid="${card}"]`)!,
            ) & Node.DOCUMENT_POSITION_FOLLOWING,
          ), "delivery-now");
        expect(above).toBe(true);
      }
    } else {
      // The card already says exactly this, so the notice would repeat it.
      await expect(notice).toHaveCount(0);
    }
    expect(seen.merges).toHaveLength(1);
  });
}

test("an approved commit with no check results says so, offers no Merge, and never says Ready to merge", async ({ page }) => {
  const seen = await openMerge(page, {
    ...CLEAN,
    checks: [],
    pullRequests: [pullRequestRow(482)],
  });
  const now = nowCard(page);
  await expect(now).toContainText("No check results for this commit");
  await expect(now).toContainText(
    "Bakery merges only what was checked, and it has no check results for commit 91d0aa3. Open the pull request to see its checks.",
  );
  await expect(now).not.toContainText("Ready to merge");
  await expect(actions(now)).toHaveCount(0);
  await expect(now.getByRole("link", { name: /Open on GitHub/ }))
    .toHaveAttribute("href", "https://github.com/o/r/pull/482");
  expect(seen.merges).toHaveLength(0);
});

test("offline, merging is disabled", async ({ page, context }) => {
  await openMerge(page, { ...CLEAN, pullRequests: [pullRequestRow(482)] });
  await context.setOffline(true);
  await expect(button(nowCard(page), "Merge")).toBeDisabled();
});

test("the merge states have no accessibility violations and fit a 390px screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMerge(page, { ...CLEAN, pullRequests: [pullRequestRow(482)] });
  await expect(button(nowCard(page), "Merge")).toBeVisible();
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > globalThis.innerWidth
  );
  expect(overflow).toBe(false);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

const MERGE_STILLS = [
  ["ready", { pullRequests: [pullRequestRow(482)] }],
  [
    "no-permission",
    { pullRequests: [pullRequestRow(482, { mayMerge: false })] },
  ],
  [
    "unknown",
    {
      pullRequests: [pullRequestRow(482)],
      mergeAttempts: [mergeAttemptRow("unknown")],
    },
  ],
  [
    "refused",
    {
      pullRequests: [pullRequestRow(482)],
      mergeAttempts: [mergeAttemptRow("refused")],
    },
  ],
  ["moved", { pullRequests: [pullRequestRow(482, { headSha: OLD })] }],
  [
    "checking",
    {
      pullRequests: [pullRequestRow(482)],
      mergeEntries: [mergeEntryRow("validating")],
    },
  ],
  [
    "no-checks",
    { checks: [], pullRequests: [pullRequestRow(482)] },
  ],
  [
    "stopped-branch",
    {
      pullRequests: [pullRequestRow(482)],
      mergeEntries: [stoppedEntry("base_moved")],
    },
  ],
  [
    "stopped-check",
    {
      pullRequests: [pullRequestRow(482)],
      mergeEntries: [stoppedEntry("checks_not_passed")],
    },
  ],
  [
    "stopped-unavailable",
    {
      pullRequests: [pullRequestRow(482)],
      mergeEntries: [stoppedEntry("unavailable")],
    },
  ],
] as const;

/**
 * The stills show one consistent state: a finished run on an approved change,
 * and a side panel that loads (nothing to show) instead of reporting an error.
 */
async function stubSidePanel(page: Page) {
  const empty = (route: Route) => route.fulfill({ json: page_([]) });
  for (
    const pattern of [
      "**/v1/conversations/*/workflow-definition-proposals*",
      "**/v1/conversations/*/messages*",
      "**/v1/conversations/*/turns*",
      "**/v1/conversations/*/participants*",
      "**/v1/plan-revisions*",
      "**/v1/questions*",
      "**/v1/coordination-plans*",
      "**/v1/runs?*",
      `**/v1/tasks/${id}/runs*`,
    ]
  ) await page.route(pattern, empty);
  await page.route(
    `**/v1/runs/${runId}/requests/mine*`,
    (route) => route.fulfill({ json: { requests: [] } }),
  );
}

async function stubStillsPage(page: Page) {
  await stubSidePanel(page);
  await page.route(
    `**/v1/runs/${runId}`,
    (route) =>
      route.fulfill({
        json: {
          ...run,
          status: "completed",
          finishedAt: "2026-01-01T00:09:00.000Z",
        },
      }),
  );
}

/** The whole delivery section: the steps, the Now card and After approval. */
async function stillOfSection(page: Page, file: string) {
  const section = page.getByTestId("delivery-section");
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({
    path: `${STILLS}/${file}`,
    animations: "disabled",
  });
}

const STILL_SIZES = [["1440", 1440, 900], ["390", 390, 844]] as const;
/** Tall enough that the whole section, steps and After approval, is in view. */
const TALL = { "1440": 2400, "390": 3200 } as const;

// One test per still: a fresh page and its own timeout and retry, so a slow or
// crashed page costs one still and not the other seven of its state.
for (const [name, scenario] of MERGE_STILLS) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: merge, ${name}, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await openMerge(page, { ...CLEAN, ...scenario }, {
          stub: stubStillsPage,
        });
        await page.setViewportSize({ width, height: TALL[size] });
        await stillOfSection(page, `merge-${name}-${size}-${scheme}.png`);
        await page.setViewportSize({ width, height });
        if (name === "ready") {
          await button(nowCard(page), "Merge").focus();
          await page.keyboard.press("Enter");
          const dialog = page.getByRole("alertdialog");
          await dialog.waitFor();
          await expect(button(dialog, "Cancel")).toBeFocused();
          await page.screenshot({
            path: `${STILLS}/merge-confirm-${size}-${scheme}.png`,
            animations: "disabled",
          });
        }
      });
    }
  }
}

for (const scheme of ["light", "dark"] as const) {
  for (const [size, width, height] of STILL_SIZES) {
    test(`still: merge, the branch is busy, ${size} ${scheme}`, async ({ page }) => {
      test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
      test.setTimeout(laneBudgetMs(90_000));
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      await openMerge(
        page,
        { ...CLEAN, pullRequests: [pullRequestRow(482)] },
        {
          stub: stubStillsPage,
          merge: (route) =>
            route.fulfill({
              status: 409,
              contentType: "application/problem+json",
              json: problemBody(
                409,
                "STATE_CONFLICT",
                "target_merge_in_progress",
              ),
            }),
        },
      );
      await button(nowCard(page), "Merge").click();
      await button(page.getByRole("alertdialog"), "Merge").click();
      await expect(page.getByTestId("delivery-merge-notice")).toContainText(
        "Another change is merging into main right now.",
      );
      await expect(page.getByRole("alertdialog")).toBeHidden();
      await page.setViewportSize({ width, height: TALL[size] });
      await stillOfSection(page, `merge-branch-busy-${size}-${scheme}.png`);
    });
  }
}

for (const scheme of ["light", "dark"] as const) {
  for (const [size, width, height] of STILL_SIZES) {
    test(`still: merge, the answer never arrived, ${size} ${scheme}`, async ({ page }) => {
      test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
      test.setTimeout(laneBudgetMs(90_000));
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      const scenario: Scenario = {
        ...CLEAN,
        pullRequests: [pullRequestRow(482)],
      };
      await openMerge(page, scenario, {
        stub: stubStillsPage,
        merge: async (route) => {
          // The answer was lost and nothing was recorded: the read that
          // follows shows the page as it was, with the notice saying why.
          await route.fulfill({
            status: 503,
            contentType: "application/problem+json",
            json: problemBody(503, "UNAVAILABLE"),
          });
        },
      });
      await button(nowCard(page), "Merge").click();
      await button(page.getByRole("alertdialog"), "Merge").click();
      await expect(page.getByTestId("delivery-merge-notice")).toContainText(
        "has no record of a merge attempt",
      );
      await expect(nowCard(page)).toContainText("Ready to merge");
      await page.setViewportSize({ width, height: TALL[size] });
      await stillOfSection(page, `merge-no-answer-${size}-${scheme}.png`);
    });
  }
}

// ---------------------------------------------------------------- #57: checks, tries, acceptance

const OUTPUT_VERSION = uuid(950);
/** One of each: a failed command with its output, a pass, a broken rule, a check that could not run. */
const REASONS: Scenario = {
  ...CLEAN,
  checks: [
    {
      name: "tests",
      head: NEW,
      result: "failed",
      minute: 1,
      exitCode: 2,
      durationMs: 134_000,
      evidence: OUTPUT_VERSION,
    },
    { name: "lint", head: NEW, result: "passed", minute: 1 },
    {
      name: "pull request title",
      head: NEW,
      result: "failed",
      minute: 1,
      kind: "title",
      reason: "rule_violation",
      durationMs: null,
    },
    {
      name: "security scan",
      head: NEW,
      result: "unavailable",
      minute: 1,
      reason: "tool_missing",
      exitCode: null,
      durationMs: null,
    },
  ],
};
/** Two repairs, the second still running; the first was asked to fix a check and a finding. */
const TRIES: Scenario = {
  checks: [
    { name: "tests", head: OLD, result: "failed", minute: 1, exitCode: 1 },
    { name: "lint", head: OLD, result: "failed", minute: 1, exitCode: 1 },
    { name: "tests", head: NEW, result: "pending", minute: 5 },
  ],
  review: {
    head: OLD,
    status: "changes_requested",
    findings: 1,
    blocking: 1,
    minute: 2,
  },
  findings: [
    findingRow(
      2,
      "blocker",
      "Refund amount is not validated against the original charge.",
    ),
  ],
  decisions: [
    decisionRow(0, "repair", "repair_selected", OLD, [sha("1")], ["tests"]),
    decisionRow(1, "repair", "repair_selected", NEW, [], ["tests", "lint"]),
  ],
};
const ACCEPTED: Scenario = {
  ...STOPPED,
  review: {
    head: NEW,
    status: "changes_requested",
    findings: 1,
    blocking: 1,
    minute: 2,
    accepted: {
      at: "2026-01-01T12:00:00.000Z",
      reason: "The finding is about generated code.",
      by: "Ana Ruiz",
    },
  },
};

/**
 * The rows of one of the section's tables: table rows on a desktop, and on a
 * phone the one card per row that the same table draws (`phone` renderer).
 */
const rowsOf = (page: Page, within: Locator) =>
  within.getByRole(
    (page.viewportSize()?.width ?? 1280) <= 743 ? "listitem" : "row",
  );

async function openDelivery(page: Page, scenario: Scenario) {
  await mockRun(page);
  await mockDelivery(page, scenario);
  await page.goto(`/tasks/${id}?tool=checks`);
  const section = page.getByTestId("delivery-section");
  await expect(section).toBeVisible();
  return section;
}

const GONE_COMMAND: Scenario = {
  ...CLEAN,
  checks: [
    {
      name: "ui-rules",
      head: NEW,
      result: "unavailable",
      minute: 1,
      reason: "command_missing",
      exitCode: null,
      durationMs: 0,
    },
    { name: "lint", head: NEW, result: "passed", minute: 1 },
  ],
};

test(
  "a check whose command is gone from the repository says so and points to the repository rules",
  async ({ page, isMobile }, testInfo) => {
    test.skip(isMobile, "One desktop still is the evidence for this row.");
    await page.setViewportSize({ width: 1440, height: 900 });
    const section = await openDelivery(page, GONE_COMMAND);
    const attention = section.getByTestId("delivery-attention");
    await expect(rowsOf(page, attention).filter({ hasText: "ui-rules" }))
      .toContainText(
        "This check's command is gone from the repository. Update the check in Settings > Repository rules.",
      );
    await section.screenshot({
      path: testInfo.outputPath("check-command-gone.png"),
    });
  },
);

test("what needs attention lists each check that did not pass with its reason, and everything settled is counted", async ({ page }) => {
  const section = await openDelivery(page, REASONS);
  const now = section.getByTestId("delivery-now");
  // Failed, could not run: counted once, in the title, as not passed.
  await expect(now).toContainText("3 checks did not pass");
  await expect(now).toContainText(
    "The change stays blocked. Send a message to say what to do next.",
  );
  const attention = section.getByTestId("delivery-attention");
  await expect(attention).toContainText("Needs attention");
  const row = (name: string) =>
    rowsOf(page, attention).filter({ hasText: name });
  // A failed command always says it ended with an error; its exit code is in Details.
  await expect(row("tests")).toContainText("Ended with an error.");
  await expect(row("tests")).not.toContainText("exit code");
  await expect(row("tests").getByRole("link", { name: "Open the output" }))
    .toHaveAttribute("href", `/files/versions/${OUTPUT_VERSION}`);
  // A broken rule links to the rules, and says its sentence once.
  await expect(row("pull request title")).toContainText(
    "Does not follow the repository's rule.",
  );
  await expect(row("pull request title")).not.toContainText(
    "A repository rule.",
  );
  await expect(
    row("pull request title").getByRole("link", {
      name: "Open repository rules",
    }),
  ).toBeVisible();
  await expect(row("security scan")).toContainText(
    "The tool it needs is not on the machine.",
  );
  // The pass is counted on one line and is not a row.
  await expect(attention).not.toContainText("lint");
  await expect(section.getByTestId("delivery-settled-checks")).toHaveText(
    "1 check passed",
  );
  // Details lists every check with its result, time and exit code.
  const details = await openLink(section, "delivery-details");
  const all = details.getByTestId("delivery-checks-rows");
  await expect(rowsOf(page, all).filter({ hasText: "tests" })).toContainText(
    "2 min 14 s",
  );
  await expect(rowsOf(page, all).filter({ hasText: "tests" })).toContainText(
    "2",
  );
  await expect(rowsOf(page, all).filter({ hasText: "lint" })).toContainText(
    "Passed",
  );
  // The time and the exit code are bare numbers, so on a wide screen this one
  // table names its columns; a phone's cards say "Exit code" in the row.
  const wide = (page.viewportSize()?.width ?? 1280) > 743;
  for (const name of ["Check", "Result", "Took", "Exit code"]) {
    const heading = all.getByRole("columnheader", { name });
    if (wide) await expect(heading).toBeVisible();
    else await expect(heading).toHaveCount(0);
  }
  if (wide) {
    // A heading row hidden for screen readers is still "visible" to Playwright
    // but its table head is one pixel tall; a drawn one is a readable row.
    const head = (await all.locator("thead").boundingBox())!;
    expect(head.height).toBeGreaterThan(16);
  }
  await expectOpensInTaskPanel(
    page,
    row("tests").getByRole("link", { name: "Open the output" }),
    `/files/versions/${OUTPUT_VERSION}`,
  );
});

test("a check list of more than five rows folds under Show all", async ({ page }) => {
  const many: Scenario = {
    ...CLEAN,
    checks: ["a", "b", "c", "d", "e", "f", "g"].map((name) => ({
      name,
      head: NEW,
      result: "failed" as const,
      minute: 1,
      exitCode: 1,
    })),
  };
  const section = await openDelivery(page, many);
  const attention = section.getByTestId("delivery-attention");
  const rows = rowsOf(page, attention.getByTestId("delivery-attention-rows"));
  // A table also has its heading row; a phone's cards do not.
  const heading = (page.viewportSize()?.width ?? 1280) <= 743 ? 0 : 1;
  // Five rows; Show all brings the rest.
  await expect(rows).toHaveCount(5 + heading);
  await attention.getByRole("button", { name: "Show all" }).click();
  await expect(rows).toHaveCount(7 + heading);
  await expect(attention.getByRole("button", { name: "Show all" }))
    .toHaveCount(0);
});

test("what Bakery tried lists every try, newest first, behind one closed link", async ({ page }) => {
  const section = await openDelivery(page, TRIES);
  const tried = section.getByTestId("delivery-tried");
  await expect(tried).not.toHaveAttribute("open");
  await openLink(section, "delivery-tried");
  const rows = rowsOf(page, tried.getByTestId("delivery-tried-rows"));
  await expect(rows.filter({ hasText: "Try 2" })).toContainText(
    "Asked to fix 2 checks that did not pass (tests and lint).",
  );
  await expect(rows.filter({ hasText: "Try 2" })).toContainText("91d0aa3");
  await expect(rows.filter({ hasText: "Try 1" })).toContainText(
    "Asked to fix 1 check that did not pass (tests) and 1 blocking finding.",
  );
  await expect(rows.filter({ hasText: "Try 1" })).toContainText("4be19c2");
  // No "Running" or "Finished" chip, and no "of 2" on the rows.
  await expect(tried.getByTestId("delivery-tried-rows")).not.toContainText(
    "Finished",
  );
  await expect(tried).toContainText(
    "Bakery stops after 2 tries or 10 minutes, whichever comes first.",
  );
  // The headline says the try count once.
  await expect(section.getByTestId("delivery-now")).toContainText(
    "try\u00a02\u00a0of\u00a02",
  );
});

test("a review accepted anyway is one line with who, when and why, and leaves nothing remaining", async ({ page }) => {
  const section = await openDelivery(page, ACCEPTED);
  const line = section.getByTestId("delivery-review-accepted");
  await expect(line).toContainText("Review accepted anyway");
  await expect(line).toContainText("by Ana Ruiz on Jan 1, 2026");
  await expect(line).toContainText("“The finding is about generated code.”");
  // The accepted finding is not a thing to attend to, and the run is not stopped.
  await expect(section.getByTestId("delivery-attention")).toHaveCount(0);
  await expect(section.getByTestId("delivery-now")).not.toContainText(
    "Bakery could not fix this",
  );
  await page.goto("about:blank");
  const clean = await openDelivery(page, CLEAN);
  await expect(clean.getByTestId("delivery-review-accepted")).toHaveCount(0);
});

// One still per state, size and scheme, like the merge stills above.
for (
  const [name, scenario] of [
    ["reasons", REASONS],
    ["tries", TRIES],
    ["accepted", ACCEPTED],
  ] as const
) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: checks, ${name}, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await openDelivery(page, scenario);
        await page.setViewportSize({ width, height: TALL[size] });
        await stillOfSection(page, `checks-${name}-${size}-${scheme}.png`);
      });
    }
  }
}

// ---------------------------------------------------------------- #57: design-ux first pass

/** One repair, running: it was asked to fix one check and one blocking finding. */
const FIXING_ONE: Scenario = {
  ...TRIES,
  decisions: [
    decisionRow(0, "repair", "repair_selected", OLD, [sha("1")], ["tests"]),
  ],
};

test("the fixing headline names what the running try was asked to fix", async ({ page }) => {
  const section = await openDelivery(page, FIXING_ONE);
  const now = section.getByTestId("delivery-now");
  await expect(now).toContainText(
    "It is working on 1 failed check and 1 review finding. Nothing for you to do yet.",
  );
  // Not the last try: nothing about what happens if it fails.
  await expect(now).not.toContainText("If this try fails");
  await page.goto("about:blank");
  // The last try says what happens next, and counts its own checks.
  const last = await openDelivery(page, TRIES);
  await expect(last.getByTestId("delivery-now")).toContainText(
    "It is working on 2 failed checks. Nothing for you to do yet. If this try fails, Bakery stops and asks you.",
  );
});

const CHECKING: Scenario = {
  checks: [{ name: "tests", head: NEW, result: "pending", minute: 1 }],
};

const RUN_ENDINGS = [
  [
    "failed",
    FAILED_RUN,
    "The run failed, so nothing is working on this now.",
  ],
  [
    "canceled",
    { ...FAILED_RUN, status: "canceled" },
    "The run was canceled, so nothing is working on this now.",
  ],
  [
    "needs_human",
    { status: "needs_human" },
    "The run stopped because it needs a person to decide. Read what it found, then send the agent a message to go on.",
  ],
] as const;

for (const [ending, over, body] of RUN_ENDINGS) {
  for (
    const [during, scenario, title] of [
      ["checking", CHECKING, "Stopped before the checks finished"],
      ["fixing", FIXING_ONE, "Stopped during fix try 1 of 2"],
    ] as const
  ) {
    test(`a ${ending} run does not claim work is going on while ${during} (#429)`, async ({ page }) => {
      await mockRun(page, over);
      await mockDelivery(page, scenario);
      await page.goto(`/tasks/${id}?tool=checks`);
      const now = page.getByTestId("delivery-now");
      await expect(now.getByRole("heading")).toHaveText(title);
      await expect(now).toContainText(body);
      await expect(now).toHaveAttribute("data-variant", "warning");
      await expect(page.getByTestId("delivery-section")).not.toContainText(
        "Nothing for you to do",
      );
      await expect(
        page.getByText("Send a message with Ask agent to try again.", {
          exact: true,
        }),
      ).toHaveCount(0);
    });
  }
}

async function offerDeliverPreset(page: Page) {
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([presetRead({
        id: "deliver-oneshot",
        revision: 1,
        digest: "a".repeat(64),
        nameKey: "workflowPresets.deliverOneshot.name",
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
}

test("a completed run with no checks or pull request says it finished without one", async ({ page }) => {
  if ((page.viewportSize()?.width ?? 0) > 743) {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await mockRun(page, { status: "completed" });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      route.fulfill({ json: { ...task, repositoryProfileId: uuid(7) } }),
  );
  await mockDelivery(page, CHECKING);
  await stubSidePanel(page);
  await offerDeliverPreset(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-now");
  await expect(now.getByRole("heading")).toHaveText(
    "Finished without a pull request",
  );
  await expect(now).toContainText(
    "This workflow made the changes but did not check them or open a pull request. Open Changes to see them, or start a new run with Deliver: small change to check them and open one.",
  );
  await expect(now).toHaveAttribute("data-variant", "information");
  await expect(page.getByTestId("delivery-section")).not.toContainText(
    "Checking the changes",
  );
  const review = page.getByTestId("delivery-settled-review");
  await expect(review).toHaveText("No review ran");
  await expect(review).toHaveAttribute("data-not-run", "");
  await expect(now.getByRole("button", { name: "Open Changes" }))
    .toBeVisible();
  await still(page, "delivery-completed-no-pull-request");
  await now.scrollIntoViewIfNeeded();
  await now.getByRole("button", {
    name: "Start a new run with Deliver: small change",
  }).click();
  await expect(page.getByRole("combobox", { name: /^Workflow/ })).toHaveValue(
    "deliver-oneshot",
  );
  const startRun = page.getByRole("button", {
    name: "Start agent",
    exact: true,
  });
  await expect(startRun).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("combobox", { name: /^Workflow/ }))
    .toBeInViewport({ ratio: 1 });
  if ((page.viewportSize()?.width ?? 0) > 743) {
    await expect(page.getByRole("heading", { name: "Start a run" }))
      .toBeInViewport();
  }
  await expect(startRun).toBeEnabled();
  await still(page, "delivery-completed-start-deliver");
});

test("Open Changes on a run that finished without a pull request opens the Changes panel", async ({ page }) => {
  await mockRun(page, { status: "completed" });
  await mockDelivery(page, CHECKING);
  await stubSidePanel(page);
  await offerDeliverPreset(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  await page.getByTestId("delivery-now").getByRole("button", {
    name: "Open Changes",
  }).click();
  await expect(page.locator('[data-tool="changes"]').first()).toBeVisible();
});

test("a Deliver run that ended before its pull request says it stopped early", async ({ page }) => {
  await mockRun(page, { status: "completed", presetId: "deliver-lean" });
  await mockDelivery(page, CHECKING);
  await stubSidePanel(page);
  await offerDeliverPreset(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-now");
  await expect(now.getByRole("heading")).toHaveText(
    "Stopped before a pull request",
  );
  await expect(now).toContainText(
    "This run ended before it opened a pull request. Read its steps to see where it stopped, or start a new run to try again.",
  );
  await expect(now.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
  await still(page, "delivery-deliver-stopped-before-pull-request");
});

async function offerDeliverAndFixedPresets(page: Page) {
  const ready = {
    revision: 1,
    digest: "a".repeat(64),
    steps: [{ id: "implement", uses: "harness.implement" }],
    acceptsTarget: false,
    defaultBudgetLimitUsd: "5.00",
    availability: {
      minimumBudgetLimitUsd: null,
      status: "ready",
      reasons: [],
    },
  };
  await page.route("**/v1/workflow-presets*", (route) =>
    route.fulfill({
      json: page_([
        presetRead({
          ...ready,
          id: "fixed-coding",
          nameKey: "workflowPresets.fixedCoding.name",
        }),
        presetRead({
          ...ready,
          id: "deliver-oneshot",
          nameKey: "workflowPresets.deliverOneshot.name",
        }),
      ]),
    }));
}

async function openStartRunAfterDeliverRun(
  page: Page,
  scenario: Scenario = CHECKING,
) {
  await mockRun(page, { status: "completed", presetId: "deliver-oneshot" });
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      route.fulfill({ json: { ...task, repositoryProfileId: uuid(7) } }),
  );
  await mockDelivery(page, scenario);
  await stubSidePanel(page);
  await offerDeliverAndFixedPresets(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  const startNew = scenario.pullRequests === undefined
    ? page.getByTestId("delivery-now").getByRole("button", {
      name: "Start a new run",
    })
    : page.locator('[data-start="new"]');
  await startNew.click();
  const workflow = page.getByRole("combobox", { name: /^Workflow/ });
  await expect(workflow).toHaveValue("deliver-oneshot");
  await expect(workflow.locator("option:checked")).toHaveText(
    "Deliver: small change",
  );
  return workflow;
}

test("Start a run preselects the workflow the last run used", async ({ page }) => {
  await openStartRunAfterDeliverRun(page);
});

test("Start a run preselects Deliver after a Deliver run that opened a pull request", async ({ page }) => {
  await openStartRunAfterDeliverRun(page, {
    ...CHECKING,
    pullRequests: [pullRequestRow(482)],
  });
});

async function openStartRunWithoutRun(page: Page) {
  await mockRun(page);
  await stubSidePanel(page);
  await page.route(
    "**/v1/approvals?*",
    (route) => route.fulfill({ json: page_([]) }),
  );
  await page.route(
    `**/v1/tasks/${id}`,
    (route) =>
      route.fulfill({
        json: { ...task, currentRunId: null, repositoryProfileId: uuid(7) },
      }),
  );
  await offerDeliverAndFixedPresets(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  const workflow = page.getByRole("combobox", { name: /^Workflow/ });
  await expect(workflow).toHaveValue("fixed-coding");
  return workflow;
}

test("Start a run keeps the default workflow when the task has no run", async ({ page }) => {
  await openStartRunWithoutRun(page);
});

for (
  const [state, open] of [
    ["preselected", openStartRunAfterDeliverRun],
    ["default", openStartRunWithoutRun],
  ] as const
) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: Start a run, ${state} workflow, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        const workflow = await open(page);
        await workflow.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: `${STILLS}/start-run-${state}-${size}-${scheme}.png`,
          animations: "disabled",
        });
      });
    }
  }
}

test("a fixed run whose step shares a Deliver step name still finished without a pull request", async ({ page }) => {
  await mockRun(page, { status: "completed", presetId: "fixed-coding" });
  await page.route(
    `**/v1/runs/${runId}/steps*`,
    (route) =>
      route.fulfill({ json: page_([{ ...step, stepKey: "plan_size" }]) }),
  );
  await mockDelivery(page, CHECKING);
  await stubSidePanel(page);
  await offerDeliverPreset(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(page.getByTestId("delivery-now").getByRole("heading"))
    .toHaveText("Finished without a pull request");
});

test("a finished run that ran no checks says none ran", async ({ page }) => {
  await mockRun(page, { status: "completed" });
  await mockDelivery(page, { ...CLEAN, checks: [] });
  await stubSidePanel(page);
  await page.goto(`/tasks/${id}?tool=checks`);
  const checks = page.getByTestId("delivery-settled-checks");
  await expect(checks).toHaveText("No checks ran");
  await expect(checks).toHaveAttribute("data-not-run", "");
  await still(page, "delivery-no-checks-ran");
});

const FIXED_AFTER_REVIEW: Scenario = {
  checks: [{ name: "tests", head: NEW, result: "pending", minute: 3 }],
  review: {
    head: OLD,
    status: "changes_requested",
    findings: 0,
    blocking: 0,
    minute: 1,
  },
};

test("a running run says its review is in progress after a new head (#429)", async ({ page }) => {
  const section = await openDelivery(page, FIXED_AFTER_REVIEW);
  await expect(section.getByTestId("delivery-settled-review")).toHaveText(
    "Review in progress",
  );
});

for (const [ending, over] of RUN_ENDINGS) {
  test(`a ${ending} run shows no check or review as in progress after a new head (#429)`, async ({ page }) => {
    await mockRun(page, over);
    await mockDelivery(page, FIXED_AFTER_REVIEW);
    await page.goto(`/tasks/${id}?tool=checks`);
    await expect(
      page.getByTestId("delivery-now").getByRole("heading"),
    ).toHaveText("Stopped before the checks finished");
    await expect(page.getByTestId("delivery-settled-review")).toHaveCount(0);
    await expect(page.getByTestId("delivery-settled-checks")).toHaveCount(0);
  });
}

const REFUSED_FILES = [
  {
    broke: "could not be checked",
    still: "file-check-failed-delivery",
    facts: { fileCheck: "probe-abandoned" },
    sentence:
      "Bakery couldn't check the file this step saved, so the step failed. Start a new run to try again.",
  },
  {
    broke: "broke its kind's rule",
    still: "file-rule-failed-delivery",
    facts: {
      fileCheck: "refused",
      fileRule:
        "A render can last at most 1 second, and this file lasts 2 seconds.",
    },
    sentence:
      "The file this step saved didn't pass Bakery's file check: A render can last at most 1 second, and this file lasts 2 seconds. Change the step's instructions, then start a new run.",
  },
] as const;

for (const refused of REFUSED_FILES) {
  test(`a run whose saved file failed its check says why on the card, once: it ${refused.broke} (#446)`, async ({ page, isMobile }) => {
    await page.setViewportSize(
      isMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    );
    await mockRun(page, FAILED_RUN);
    await quietTaskReads(page);
    await page.route(
      `**/v1/runs/${runId}/steps*`,
      (route) =>
        route.fulfill({
          json: page_([{
            ...step,
            status: "failed",
            error: {
              code: "FREEFORM_FILE_PROBE_REFUSED",
              ...refused.facts,
              message: refused.sentence,
              retryable: false,
            },
          }]),
        }),
    );
    await mockDelivery(page, CHECKING);
    await page.goto(`/tasks/${id}?tool=checks`);
    await expect(page.getByTestId("delivery-now"))
      .toContainText(refused.sentence);
    await expect(page.locator('[data-placement="line"]')).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Run steps" }))
      .toContainText("Failed");
    await expect(page.getByText(refused.sentence)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Start a new run" }))
      .toBeVisible();
    await still(page, refused.still);
  });
}

test("a run stopped by a seat limit keeps its line and the card gives no second instruction (#429)", async ({ page }) => {
  await mockRun(page, {
    ...FAILED_RUN,
    seatLimitStop: true,
  });
  await mockDelivery(page, CHECKING);
  await page.goto(`/tasks/${id}?tool=checks`);
  const now = page.getByTestId("delivery-now");
  await expect(now).toContainText(
    "The run failed, so nothing is working on this now.",
  );
  await expect(now).not.toContainText("Agent");
  await expect(page.locator('[data-placement="line"]')).toHaveText(
    "Raise the seat's limit, then start a new run.",
  );
  await expect(page.getByRole("button", { name: "Start a new run" }))
    .toBeVisible();
});

test(
  "the reason takes the width the name does not, in the body colour, and the link ends the row",
  async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile",
      "the table is a desktop layout",
    );
    const section = await openDelivery(page, STOPPED);
    const attention = section.getByTestId("delivery-attention");
    // The first row is the table's own (hidden) heading row.
    const cells = rowsOf(page, attention.getByTestId("delivery-attention-rows"))
      .nth(1).getByRole("cell");
    const [name, why] = [
      await cells.nth(0).boundingBox(),
      await cells.nth(1).boundingBox(),
    ];
    expect(name).not.toBeNull();
    expect(why).not.toBeNull();
    // The reason has clearly more room than the name (not equal thirds).
    expect(why!.width).toBeGreaterThan(name!.width * 1.2);
    // The whole finding is on screen: nothing is cut behind Show all.
    await expect(attention.getByRole("button", { name: "Show all" }))
      .toHaveCount(0);
    const finding = attention.getByText(
      "Refund amount is not validated against the original charge.",
    );
    await expect(finding).toBeVisible();
    // The body colour, not the muted grey of a caption.
    const nameColour = await cells.nth(0).evaluate((node) =>
      getComputedStyle(node).color
    );
    const findingColour = await finding.evaluate((node) =>
      getComputedStyle(node).color
    );
    expect(findingColour).toBe(nameColour);
  },
);

test(
  "on a phone the headline button is as wide as the headline",
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "a phone layout");
    const section = await openDelivery(page, STOPPED);
    const now = (await section.getByTestId("delivery-now").boundingBox())!;
    const button = (await section.getByTestId("delivery-now")
      .getByRole("button", { name: "Tell Bakery what to change" })
      .boundingBox())!;
    // Full width inside the banner's own padding, and a 44px target.
    expect(button.width).toBeGreaterThan(now.width - 64);
    expect(button.height).toBeGreaterThanOrEqual(44);
  },
);

test(
  "the two links share one row, and the one that opens takes the whole row",
  async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "a wide-screen layout");
    const section = await openDelivery(page, STOPPED);
    const summary = (testId: string) =>
      section.getByTestId(testId).locator("summary").first();
    const tried = (await summary("delivery-tried").boundingBox())!;
    const details = (await summary("delivery-details").boundingBox())!;
    expect(Math.abs(tried.y - details.y)).toBeLessThan(4);
    expect(details.x).toBeGreaterThan(tried.x + tried.width);
    // Open, "What Bakery tried" has the section's width, and Details moves under it.
    await openLink(section, "delivery-tried");
    const open = (await section.getByTestId("delivery-tried").boundingBox())!;
    const attention =
      (await section.getByTestId("delivery-attention").boundingBox())!;
    expect(open.width).toBeGreaterThan(attention.width * 0.9);
    const moved = (await summary("delivery-details").boundingBox())!;
    expect(moved.y).toBeGreaterThan(open.y + open.height - 4);
  },
);

test("a long accepted-anyway line wraps beside its icon, not under it", async ({ page }) => {
  const section = await openDelivery(page, {
    ...ACCEPTED,
    review: {
      ...ACCEPTED.review!,
      accepted: {
        at: "2026-01-01T12:00:00.000Z",
        reason:
          "The finding is about generated code that nobody edits by hand, so the check is noise here and the team agreed to accept it for this change.",
        by: "Ana Ruiz",
      },
    },
  });
  const line = section.getByTestId("delivery-review-accepted");
  const icon = (await line.locator("svg").first().boundingBox())!;
  const text = (await line.locator('[data-led="text"]').boundingBox())!;
  expect(text.x).toBeGreaterThanOrEqual(icon.x + icon.width - 1);
  expect(text.height).toBeGreaterThan(24);
});

// The states design-ux asked to see with both links open, desktop and phone.
for (
  const [name, scenario, approve] of [
    ["tried", STOPPED, false],
    ["out-of-date", FIXING, false],
    ["approval", CLEAN, true],
    ["first-check", {
      checks: [{
        name: "tests",
        head: NEW,
        result: "pending" as const,
        minute: 1,
      }],
    }, false],
  ] as const
) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: open, ${name}, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await mockRun(page);
        await mockDelivery(page, scenario);
        if (approve) await mockApprovals(page, [approvalRow()]);
        await page.goto(`/tasks/${id}?tool=checks`);
        const section = page.getByTestId("delivery-section");
        await expect(section.getByTestId("delivery-now")).toBeVisible();
        // Both links open: "What Bakery tried" exists once a repair was tried.
        const tried = (scenario.decisions ?? []).some((entry) =>
          entry.decision === "repair"
        );
        if (tried) await openLink(section, "delivery-tried");
        await openLink(section, "delivery-details");
        if (tried) {
          await expect(section.getByTestId("delivery-tried")).toHaveAttribute(
            "open",
            "",
          );
        }
        await page.setViewportSize({ width, height: TALL[size] });
        await stillOfSection(page, `open-${name}-${size}-${scheme}.png`);
      });
    }
  }
}

const merged = () => [
  pullRequestRow(482, { status: "merged", mergedSha: sha("9") }),
];
const releaseSection = (page: Page) =>
  page.getByTestId("delivery-release-details");
const goBackButton = (page: Page) =>
  page.getByRole("button", { name: "Roll back", exact: true });

async function openRelease(
  page: Page,
  scenario: Pick<Scenario, "deployments" | "role">,
) {
  await openApproved(page, { ...CLEAN, pullRequests: merged(), ...scenario });
}

async function mockGoBack(
  page: Page,
  reply: { status: number; reason?: string; code?: string },
) {
  const posted: { body: unknown; key: string | undefined; url: string }[] = [];
  await page.route("**/v1/deployments/*/rollbacks", (route) => {
    const request = route.request();
    posted.push({
      body: request.postDataJSON(),
      key: request.headers()["idempotency-key"],
      url: request.url(),
    });
    if (reply.status < 300) {
      return route.fulfill({
        json: deploymentRow("rolling_back", { version: 4 }),
      });
    }
    return route.fulfill({
      status: reply.status,
      contentType: "application/problem+json",
      json: problemBody(
        reply.status,
        reply.code ?? "STATE_CONFLICT",
        reply.reason,
      ),
    });
  });
  return posted;
}

test("a healthy release says so, and Details names it and the one kept before it", async ({ page }) => {
  await openRelease(page, { deployments: [deploymentRow("healthy")] });
  await expect(nowCard(page)).toContainText("Nothing is waiting for you");
  await expect(
    nowCard(page).getByRole("link", { name: "Choose the next issue" }),
  ).toHaveAttribute(
    "href",
    new RegExp(`/tasks/issues\\?repository=${uuid(13)}`),
  );
  await expect(
    nowCard(page).getByRole("link", { name: "Choose the next issue" }),
  ).toHaveAttribute("target", "_blank");
  await expect(
    nowCard(page).getByRole("link", {
      name: "Choose the next issue (opens in a new tab)",
    }),
  ).toBeVisible();
  await expect(button(nowCard(page), "Roll back"))
    .toHaveCount(0);
  await openLink(page.getByTestId("delivery-section"), "delivery-details");
  await expect(releaseSection(page)).toContainText("This release");
  await expect(releaseSection(page)).toContainText(
    `${NEW.slice(0, 7)} to staging`,
  );
  await expect(releaseSection(page)).toContainText("Release before it");
  await expect(releaseSection(page)).toContainText(
    "kept, so staging can roll back to it",
  );
  await expect(goBackButton(page)).toBeVisible();
});

test("the first release has no release before it and no Roll back", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("healthy", {
      previousDeploymentId: null,
      previousCommitSha: null,
    })],
  });
  await openLink(page.getByTestId("delivery-section"), "delivery-details");
  await expect(releaseSection(page)).not.toContainText("Release before it");
  await expect(goBackButton(page)).toHaveCount(0);
});

test("a release to the preview environment is never called Preview", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("healthy", { environment: "preview" })],
  });
  await expect(nowCard(page)).toContainText("Nothing is waiting for you");
});

test("a degraded release offers Roll back in the headline; a reason is required and the request keeps it", async ({ page }) => {
  await openRelease(page, { deployments: [deploymentRow("degraded")] });
  await expect(nowCard(page)).toContainText(
    "The release in staging is not healthy",
  );
  await expect(nowCard(page)).toContainText(
    "Roll back to restore 4444444.",
  );
  const posted = await mockGoBack(page, { status: 200 });
  await button(nowCard(page), "Roll back").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Roll back staging to 4444444?");
  await expect(dialog.getByRole("heading").locator("[data-reference-trigger]"))
    .toHaveText("4444444");
  await expect(dialog).toContainText("This change stays merged");
  const confirm = dialog.getByRole("button", {
    name: "Roll back",
    exact: true,
  });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toContainText("Write why you are rolling back.");
  await expect(dialog.getByLabel(/Why are you rolling back/)).toBeFocused();
  expect(posted).toHaveLength(0);
  await dialog.getByLabel(/Why are you rolling back/).fill("   ");
  await confirm.click();
  await expect(dialog).toContainText("Write why you are rolling back.");
  expect(posted).toHaveLength(0);
  await dialog.getByLabel(/Why are you rolling back/).fill(
    "p95 latency doubled",
  );
  await expect(dialog).not.toContainText("Write why you are rolling back.");
  await confirm.click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].body).toEqual({ reason: "p95 latency doubled" });
  expect(posted[0].key).toBeTruthy();
  expect(posted[0].url).toContain(`/v1/deployments/${uuid(950)}/rollbacks`);
});

test("rolling back shows as rolling back once the read says so", async ({ page }) => {
  await openRelease(page, { deployments: [deploymentRow("degraded")] });
  await mockGoBack(page, { status: 200 });
  await page.route(
    "**/v1/deployments?*",
    (route) =>
      route.fulfill({
        json: page_([deploymentRow("rolling_back", { version: 4 })]),
      }),
  );
  await button(nowCard(page), "Roll back").click();
  await page.getByLabel(/Why are you rolling back/).fill("It is slow.");
  await page.getByRole("alertdialog").getByRole("button", {
    name: "Roll back",
    exact: true,
  }).click();
  await expect(nowCard(page)).toContainText("Rolling back to 4444444");
  await expect(
    nowCard(page).getByRole("heading").locator("[data-reference-trigger]"),
  )
    .toHaveText("4444444");
});

for (
  const refusal of [
    {
      name: "a newer release replaced it",
      reply: { status: 409, reason: "not_current_release" },
      words: "A newer release has replaced this one. Reload to see it.",
    },
    {
      name: "the outcome is unknown",
      reply: { status: 409, reason: "outcome_unknown" },
      words:
        "Bakery cannot tell whether the release finished, so it cannot roll back yet.",
    },
    {
      name: "the person may not deploy",
      reply: { status: 403, code: "AUTH_FORBIDDEN" },
      words:
        "You do not have permission to deploy this repository. Ask an administrator.",
    },
  ] as const
) {
  test(`a refusal because ${refusal.name} is one notice in the dialog and keeps the reason`, async ({ page }) => {
    await openRelease(page, { deployments: [deploymentRow("degraded")] });
    await mockGoBack(page, refusal.reply);
    await button(nowCard(page), "Roll back").click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByLabel(/Why are you rolling back/).fill("It is slow.");
    await dialog.getByRole("button", { name: "Roll back", exact: true })
      .click();
    await expect(dialog.getByTestId("delivery-go-back-notice")).toHaveText(
      refusal.words,
    );
    await expect(dialog.getByLabel(/Why are you rolling back/)).toHaveValue(
      "It is slow.",
    );
  });
}

test("a viewer gets no Roll back button and is told who can", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded")],
    role: "viewer",
  });
  await expect(nowCard(page)).toContainText(
    "Someone who may deploy can roll back to 4444444.",
  );
  await expect(goBackButton(page)).toHaveCount(0);
});

test("a failed release offers Roll back, and a failed rollback is the headline", async ({ page }) => {
  await openRelease(page, { deployments: [deploymentRow("failed")] });
  await expect(nowCard(page)).toContainText(
    "The release in staging is failing",
  );
  await expect(nowCard(page)).toContainText(
    "The release did not finish. Roll back to restore 4444444.",
  );
  await expect(button(nowCard(page), "Roll back")).toBeVisible();
  await page.unroute("**/v1/deployments?*");
  await page.route(
    "**/v1/deployments?*",
    (route) =>
      route.fulfill({
        json: page_([deploymentRow("failed", { rollbackFailed: true })]),
      }),
  );
  await page.reload();
  await expect(nowCard(page)).toContainText("The rollback did not finish");
  await expect(nowCard(page)).toContainText(
    "Staging may not be running any release. Ask an administrator to check it.",
  );
  await expect(button(nowCard(page), "Roll back")).toHaveCount(0);
});

test("before the merge, or with no release, the headline is the one it was", async ({ page }) => {
  await openApproved(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    deployments: [deploymentRow("healthy")],
  });
  await expect(nowCard(page)).not.toContainText("Nothing is waiting for you");
  await expect(releaseSection(page)).toHaveCount(0);
});

const pathLine = (page: Page) => page.getByTestId("delivery-path-line");

test("the settled line shows the path from issue to release, each part a link where it has an address", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("healthy")],
    trace: traceBody({
      deployment: traceDeployment("healthy"),
      allowedActions: ["rollback"],
    }),
  });
  const line = pathLine(page);
  await expect(line).toContainText("Issue acme/web#7");
  await expect(line).toContainText("Pull request #482");
  await expect(line).toContainText("Merged as 9999999");
  await expect(line.locator("[data-reference-trigger]")).toHaveText("9999999");
  await expect(line).toContainText("Running in staging");
  await expect(line.getByRole("link", { name: /acme\/web#7/ }))
    .toHaveAttribute("href", "https://github.com/acme/web/issues/7");
  await expect(line.getByRole("link", { name: /#482/ }))
    .toHaveAttribute("href", "https://github.com/o/r/pull/482");
  await expect(line.getByRole("link")).toHaveCount(2);
});

test("the path says Running only while the release is healthy, and leaves out an issue it does not have", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded")],
    trace: traceBody({
      issue: null,
      deployment: traceDeployment("degraded"),
    }),
  });
  const line = pathLine(page);
  await expect(line).toContainText("Pull request #482");
  await expect(line).toContainText("Merged as 9999999");
  await expect(line).not.toContainText("Issue");
  await expect(line).not.toContainText("Running in");
});

test("the path wraps on a phone without a sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRelease(page, {
    deployments: [deploymentRow("healthy")],
    trace: traceBody({
      deployment: traceDeployment("healthy"),
      allowedActions: ["rollback"],
    }),
  });
  const line = pathLine(page);
  await expect(line).toContainText("Running in staging");
  const box = (await line.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
    ),
  ).toBeLessThanOrEqual(0);
});

for (
  const [size, width, height, scheme] of [
    ["1440", 1440, 900, "light"],
    ["390", 390, 844, "dark"],
  ] as const
) {
  test(`still: the path on the settled line, ${size} ${scheme}`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height });
    await openReleaseStill(
      page,
      deploymentRow("healthy"),
      undefined,
      traceBody({
        deployment: traceDeployment("healthy"),
        allowedActions: ["rollback"],
      }),
    );
    await expect(pathLine(page)).toContainText("Running in staging");
    await releaseStill(page, `path-${size}-${scheme}.png`);
  });
}

test("Roll back shows only when the trace lists rollback, never disabled", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded")],
    trace: traceBody({
      deployment: traceDeployment("degraded"),
      allowedActions: [],
    }),
  });
  await expect(nowCard(page)).toContainText(
    "Someone who may deploy can roll back to 4444444.",
  );
  await expect(button(nowCard(page), "Roll back")).toHaveCount(0);
});

test("Roll back is offered when the trace lists it, and asks before it acts", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded")],
    role: "viewer",
    trace: traceBody({
      deployment: traceDeployment("degraded"),
      allowedActions: ["rollback"],
    }),
  });
  await expect(nowCard(page)).toContainText("Roll back to restore 4444444.");
  const posted = await mockGoBack(page, { status: 200 });
  await button(nowCard(page), "Roll back").click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Roll back staging to 4444444?");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(posted).toHaveLength(0);
});

test("a rollback that did not finish is the headline and offers no Roll back", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("failed", { rollbackFailed: true })],
    trace: traceBody({
      deployment: traceDeployment("failed", {
        rollback: {
          available: true,
          failed: true,
          previousRevision: sha("4").slice(0, 40),
        },
      }),
      allowedActions: ["rollback"],
    }),
  });
  await expect(nowCard(page)).toContainText("The rollback did not finish");
  await expect(nowCard(page)).toContainText(
    "Staging may not be running any release. Ask an administrator to check it.",
  );
  await expect(button(nowCard(page), "Roll back")).toHaveCount(0);
});

test("Give Bakery more tries shows only when the trace lists allow_more_tries", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, {
    ...STOPPED,
    trace: traceBody({ allowedActions: [] }),
  });
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toContainText("Bakery could not fix this");
  await expect(button(nowCard(page), "Give Bakery more tries")).toHaveCount(0);
  await page.unroute(`**/v1/runs/${runId}/delivery`);
  await page.route(`**/v1/runs/${runId}/delivery`, (route) =>
    route.fulfill({
      json: traceBody({ allowedActions: ["allow_more_tries"] }),
    }));
  await page.reload();
  await expect(button(nowCard(page), "Give Bakery more tries")).toBeVisible();
});

test("an unknown reason Bakery cannot merge adds one row, a known one adds none", async ({ page }) => {
  await mockRun(page);
  await mockDelivery(page, {
    ...CLEAN,
    pullRequests: [pullRequestRow(482)],
    trace: traceBody({
      merge: { state: "none", mergedSha: null, attemptId: null },
      missingEvidence: ["candidate_moved", "something_new"],
    }),
  });
  await mockApprovals(page, [approvedRow()]);
  await page.goto(`/tasks/${id}?tool=checks`);
  const attention = page.getByTestId("delivery-attention");
  await expect(attention).toContainText("Bakery cannot merge this yet");
  await page.unroute(`**/v1/runs/${runId}/delivery`);
  await page.route(`**/v1/runs/${runId}/delivery`, (route) =>
    route.fulfill({
      json: traceBody({
        merge: { state: "none", mergedSha: null, attemptId: null },
        missingEvidence: ["candidate_moved", "review_missing"],
      }),
    }));
  await page.reload();
  await expect(nowCard(page)).toBeVisible();
  await expect(page.getByText("Bakery cannot merge this yet")).toHaveCount(0);
});

const RELEASE_STILLS: [
  string,
  Parameters<typeof deploymentRow>,
  Pick<Scenario, "role">,
][] = [
  ["releasing", ["queued"], {}],
  ["checking", ["verifying"], {}],
  ["healthy", ["healthy"], {}],
  ["degraded", ["degraded"], {}],
  ["degraded-viewer", ["degraded"], { role: "viewer" }],
  ["failed", ["failed"], {}],
  ["failed-rollback", ["failed", { rollbackFailed: true }], {}],
  ["unknown", ["unknown"], {}],
  ["going-back", ["rolling_back"], {}],
  ["went-back", ["rolled_back"], {}],
  ["preview-environment", ["healthy", { environment: "preview" }], {}],
];

async function openReleaseStill(
  page: Page,
  deployment: ReturnType<typeof deploymentRow>,
  role?: Scenario["role"],
  trace?: Scenario["trace"],
) {
  await mockRun(page);
  await mockDelivery(page, {
    ...CLEAN,
    pullRequests: merged(),
    deployments: [deployment],
    ...(role === undefined ? {} : { role }),
    ...(trace === undefined ? {} : { trace }),
  });
  await mockApprovals(page, [approvedRow()]);
  await stubStillsPage(page);
  await page.route(
    `**/v1/tasks/${id}`,
    (route) => route.fulfill({ json: { ...task, status: "completed" } }),
  );
  await page.goto(`/tasks/${id}?tool=checks`);
  await expect(nowCard(page)).toBeVisible();
}

async function releaseStill(page: Page, file: string) {
  await page.getByTestId("delivery-section").evaluate((element) =>
    element.scrollIntoView({ block: "start" })
  );
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.screenshot({ path: `${STILLS}/${file}`, animations: "disabled" });
}

for (const [name, args, scenario] of RELEASE_STILLS) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: release, ${name}, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await openReleaseStill(page, deploymentRow(...args), scenario.role);
        await releaseStill(page, `release-${name}-${size}-${scheme}.png`);
        if (name === "healthy") {
          await openLink(
            page.getByTestId("delivery-section"),
            "delivery-details",
          );
          await expect(goBackButton(page)).toBeVisible();
          await releaseStill(
            page,
            `release-healthy-details-${size}-${scheme}.png`,
          );
        }
      });
    }
  }
}

const DIALOG_STILLS = [
  ["not-current", { status: 409, reason: "not_current_release" }],
  ["outcome-unknown", { status: 409, reason: "outcome_unknown" }],
  ["forbidden", { status: 403, code: "AUTH_FORBIDDEN" }],
  ["error", { status: 422, code: "UNPROCESSABLE" }],
  ["no-answer", { status: 500, code: "INTERNAL_ERROR" }],
] as const;

for (const [size, width, height] of STILL_SIZES) {
  test(`still: release, dialog, ${size} light`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    test.setTimeout(laneBudgetMs(120_000));
    await page.setViewportSize({ width, height });
    await openReleaseStill(page, deploymentRow("degraded"));
    await button(nowCard(page), "Roll back").click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await page.screenshot({
      path: `${STILLS}/release-dialog-before-${size}-light.png`,
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Roll back", exact: true })
      .click();
    await expect(dialog).toContainText("Write why you are rolling back.");
    await page.screenshot({
      path: `${STILLS}/release-dialog-empty-reason-${size}-light.png`,
      animations: "disabled",
    });
    await dialog.getByLabel(/Why are you rolling back/).fill(
      "p95 latency doubled",
    );
    for (const [notice, reply] of DIALOG_STILLS) {
      await mockGoBack(page, reply);
      await dialog.getByRole("button", { name: "Roll back", exact: true })
        .click();
      await expect(dialog.getByTestId("delivery-go-back-notice")).toBeVisible();
      await page.screenshot({
        path: `${STILLS}/release-dialog-${notice}-${size}-light.png`,
        animations: "disabled",
      });
    }
  });
}

test("a developer is offered Roll back in the headline of a degraded release", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded")],
    role: "developer",
  });
  await expect(nowCard(page)).toContainText("Roll back to restore 4444444.");
  await expect(button(nowCard(page), "Roll back"))
    .toBeVisible();
});

test("a developer is offered Roll back in Details of a healthy release", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("healthy")],
    role: "developer",
  });
  await expect(button(nowCard(page), "Roll back"))
    .toHaveCount(0);
  await openLink(page.getByTestId("delivery-section"), "delivery-details");
  await expect(goBackButton(page)).toBeVisible();
});

test("a developer without the deploy grant gets one permission notice and keeps the reason", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded")],
    role: "developer",
  });
  const posted = await mockGoBack(page, {
    status: 403,
    code: "AUTH_FORBIDDEN",
  });
  await button(nowCard(page), "Roll back").click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByLabel(/Why are you rolling back/).fill("It is slow.");
  await dialog.getByRole("button", { name: "Roll back", exact: true }).click();
  await expect(dialog.getByTestId("delivery-go-back-notice")).toHaveText(
    "You do not have permission to deploy this repository. Ask an administrator.",
  );
  await expect(dialog.getByLabel(/Why are you rolling back/)).toHaveValue(
    "It is slow.",
  );
  expect(posted).toHaveLength(1);
});

test("a developer is offered no Roll back when there is no release before it", async ({ page }) => {
  await openRelease(page, {
    deployments: [deploymentRow("degraded", {
      previousDeploymentId: null,
      previousCommitSha: null,
    })],
    role: "developer",
  });
  await expect(goBackButton(page)).toHaveCount(0);
  await expect(nowCard(page)).not.toContainText("Roll back to restore");
});

const TRIES_STILLS = [
  ["out-of-tries", {}],
  ["out-of-tries-viewer", { role: "developer" }],
] as const;

for (const [name, scenario] of TRIES_STILLS) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: delivery, ${name}, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await mockRun(page);
        await mockDelivery(page, { ...STOPPED, ...scenario });
        await stubStillsPage(page);
        await page.goto(`/tasks/${id}?tool=checks`);
        await expect(nowCard(page)).toBeVisible();
        await page.setViewportSize({ width, height: TALL[size] });
        await stillOfSection(page, `delivery-${name}-${size}-${scheme}.png`);
        await page.setViewportSize({ width, height });
        if (name === "out-of-tries") {
          await button(nowCard(page), "Give Bakery more tries").click();
          await expect(
            page.getByRole("dialog", { name: "Give Bakery more tries?" }),
          ).toBeVisible();
          await page.screenshot({
            path: `${STILLS}/delivery-more-tries-dialog-${size}-${scheme}.png`,
            animations: "disabled",
          });
        }
      });
    }
  }
}

for (const scheme of ["light", "dark"] as const) {
  for (const [size, width, height] of STILL_SIZES) {
    test(`still: run id in Details, ${size} ${scheme}`, async ({ page }) => {
      test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      await mockRun(page);
      await mockDelivery(page, CLEAN);
      await stubStillsPage(page);
      await page.goto(`/tasks/${id}?tool=checks`);
      await openRunTool(page);
      const row = page.getByTestId("run-id-row");
      await expect(row).toContainText("Run ID");
      await row.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: `${STILLS}/run-id-details-${size}-${scheme}.png`,
        animations: "disabled",
      });
    });
  }
}

const RULED_STILLS = [["1440", "light"], ["390", "dark"]] as const;

for (const [size, scheme] of RULED_STILLS) {
  const [, width, height] = STILL_SIZES.find((entry) => entry[0] === size)!;
  const prepare = async (page: Page) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width, height });
  };
  const openDialog = async (page: Page) => {
    await stubStillsPage(page);
    await page.goto(`/tasks/${id}?tool=checks`);
    await button(nowCard(page), "Give Bakery more tries").click();
    const dialog = page.getByRole("dialog", {
      name: "Give Bakery more tries?",
    });
    await expect(dialog).toBeVisible();
    return dialog;
  };

  test(`still: delivery, all 8 used, ${size} ${scheme}`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    await prepare(page);
    await mockRun(page);
    await mockDelivery(page, ALL_USED);
    await stubStillsPage(page);
    await page.goto(`/tasks/${id}?tool=checks`);
    await expect(nowCard(page)).toContainText("All 8 tries are used.");
    await page.setViewportSize({ width, height: TALL[size] });
    await stillOfSection(page, `delivery-all-8-used-${size}-${scheme}.png`);
  });

  test(`still: more tries, too many, ${size} ${scheme}`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    await prepare(page);
    await mockRun(page);
    await mockDelivery(page, STOPPED);
    await mockMoreTries(page, {
      status: 409,
      reason: "allowance_exceeds_workflow_maximum",
    });
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: "Give more tries" }).click();
    await expect(dialog).toContainText("Enter 6 or fewer.");
    await page.screenshot({
      path: `${STILLS}/delivery-more-tries-too-many-${size}-${scheme}.png`,
      animations: "disabled",
    });
  });

  test(`still: more tries, no answer, ${size} ${scheme}`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    await prepare(page);
    await mockRun(page);
    await mockDelivery(page, STOPPED);
    await mockMoreTries(page, { status: 500 });
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: "Give more tries" }).click();
    await expect(dialog.getByTestId("delivery-more-tries-notice"))
      .toContainText(
        "Bakery did not answer.",
      );
    await page.screenshot({
      path: `${STILLS}/delivery-more-tries-no-answer-${size}-${scheme}.png`,
      animations: "disabled",
    });
  });

  test(`still: delivery, paused run, ${size} ${scheme}`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    await prepare(page);
    await mockRun(page);
    await page.route(
      `**/v1/runs/${runId}`,
      (route) => route.fulfill({ json: { ...run, status: "paused" } }),
    );
    await mockDelivery(page, CLEAN);
    await stubSidePanel(page);
    await page.goto(`/tasks/${id}?tool=checks`);
    await expect(page.getByRole("button", { name: "Resume run" }))
      .toBeVisible();
    await expect(nowCard(page)).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: `${STILLS}/delivery-paused-${size}-${scheme}.png`,
      animations: "disabled",
    });
  });
}

const BLOCKED_CHECK: Check = {
  name: "deno check",
  head: NEW,
  result: "failed",
  minute: 1,
  exitCode: 1,
  reason: "blocked_host",
  durationMs: 4_000,
  evidence: OUTPUT_VERSION,
};
const BLOCKED: Scenario = {
  ...CLEAN,
  checks: [
    BLOCKED_CHECK,
    { name: "lint", head: NEW, result: "passed", minute: 1 },
  ],
};
const BLOCKED_TWO: Scenario = {
  ...CLEAN,
  checks: [
    BLOCKED_CHECK,
    { ...BLOCKED_CHECK, name: "tests" },
  ],
};
const blockedOn = (
  hosts: string[],
  scenario: Partial<Scenario> = {},
): Scenario => ({
  ...BLOCKED,
  ...scenario,
  checks: [
    { ...BLOCKED_CHECK, blockedHosts: hosts },
    { name: "lint", head: NEW, result: "passed", minute: 1 },
  ],
});
const KNOWN = blockedOn(["jsr.io"]);
const MIXED: Scenario = {
  ...KNOWN,
  checks: [
    { ...BLOCKED_CHECK, blockedHosts: ["jsr.io"] },
    {
      name: "tests",
      head: NEW,
      result: "failed",
      minute: 1,
      exitCode: 1,
      durationMs: 4_000,
    },
  ],
};
const NOT_HOST_NAMES = ["*.example.com", "10.0.0.1", "printer.local"];

test.describe("a check that needed a host it may not reach", () => {
  test("an administrator is given a link that opens repository setup at the hosts card", async ({ page }) => {
    const section = await openDelivery(page, BLOCKED);
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText(
      "deno check tried to reach the network and was blocked.",
    );
    await expect(now).toContainText(
      "This repository's checks can only reach the hosts allowed in repository setup.",
    );
    const open = now.getByRole("link", { name: "Open repository setup" });
    await expect(open).toBeVisible();
    const href = await open.getAttribute("href");
    expect(href).toContain(`/projects/repositories/${uuid(5)}`);
    expect(href).toContain("hosts=allow");
    await expect(
      now.getByRole("button", { name: "Tell Bakery what to change" }),
    ).toHaveCount(0);
  });

  test("an administrator is told which host the check output named and can allow it", async ({ page }) => {
    const section = await openDelivery(page, KNOWN);
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("deno check needed jsr.io");
    await expect(now).toContainText("The check output named jsr.io.");
    const allow = now.getByRole("link", {
      name: "Allow jsr.io in repository setup",
    });
    await expect(allow).toBeVisible();
    const href = await allow.getAttribute("href");
    expect(href).toContain("hosts=allow");
    expect(href).toContain("host=jsr.io");
  });

  test("a developer is told which host and to ask an administrator to allow it", async ({ page }) => {
    const section = await openDelivery(page, { ...KNOWN, role: "developer" });
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("deno check needed jsr.io");
    await expect(now).toContainText(
      "Ask an organization administrator to allow it.",
    );
    await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
      0,
    );
  });

  test("a host that is allowed by now is said so and the link is not offered for it", async ({ page }) => {
    const section = await openDelivery(page, {
      ...KNOWN,
      checkHosts: ["jsr.io"],
    });
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText(
      "jsr.io is allowed now. Run the checks again to use it.",
    );
    await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
      0,
    );
  });

  for (const name of NOT_HOST_NAMES) {
    test(`a reported name that is not a public host (${name}) is never shown or offered`, async ({ page }) => {
      const section = await openDelivery(page, blockedOn([name]));
      const now = section.getByTestId("delivery-now");
      await expect(now).toContainText(
        "deno check tried to reach the network and was blocked.",
      );
      await expect(now).not.toContainText(name);
      const open = now.getByRole("link", { name: "Open repository setup" });
      await expect(open).toBeVisible();
      expect(await open.getAttribute("href")).not.toContain("host=");
    });
  }

  test("the raw output of the check is behind a disclosure", async ({ page }) => {
    const section = await openDelivery(page, BLOCKED);
    const now = section.getByTestId("delivery-now");
    await now.getByText("Show the check output").click();
    await expect(now.getByRole("link", { name: "deno check" })).toHaveAttribute(
      "href",
      `/files/versions/${OUTPUT_VERSION}`,
    );
  });

  test("a developer is told to ask an administrator and is offered no link", async ({ page }) => {
    const section = await openDelivery(page, { ...BLOCKED, role: "developer" });
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText(
      "Ask an organization administrator to open repository setup.",
    );
    await expect(now.getByRole("link", { name: "Open repository setup" }))
      .toHaveCount(0);
    await expect(
      now.getByRole("button", { name: "Tell Bakery what to change" }),
    ).toBeVisible();
    await now.getByText("Show the check output").click();
    await expect(now.getByRole("link", { name: "deno check" })).toBeVisible();
  });

  test("another check that failed for a different reason keeps its own headline and gains the blocked host line and link", async ({ page }) => {
    const section = await openDelivery(page, MIXED);
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("2 checks did not pass");
    await expect(now).toContainText("The change stays blocked.");
    await expect(now).toContainText("It also needed jsr.io, which is blocked.");
    await expect(now).not.toContainText("deno check needed jsr.io");
    const allow = now.getByRole("link", {
      name: "Allow jsr.io in repository setup",
    });
    const tell = now.getByRole("button", {
      name: "Tell Bakery what to change",
    });
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: width!, height: height! });
      await expect(allow).toBeVisible();
      await expect(allow).toHaveAttribute("data-variant", "outline");
      await expect(tell).toBeVisible();
      await expect(tell).toHaveAttribute("data-variant", "default");
    }
    expect(await allow.getAttribute("href")).toContain("host=jsr.io");
  });

  for (
    const [read, who, role, archived, after] of [
      ["repositoryRead", "an administrator", "admin", false, null],
      [
        "repositoryRead",
        "an administrator",
        "admin",
        true,
        "This repository is archived",
      ],
      [
        "repositoryRead",
        "a developer",
        "developer",
        false,
        "Ask an organization administrator",
      ],
      [
        "repositoryRead",
        "a developer",
        "developer",
        true,
        "This repository is archived",
      ],
      ["checkHostsRead", "an administrator", "admin", false, null],
      [
        "checkHostsRead",
        "a developer",
        "developer",
        false,
        "Ask an organization administrator",
      ],
    ] as const
  ) {
    test(`${who} sees no line about who can change the hosts until the ${read} resolves (${archived ? "archived" : "active"})`, async ({ page }) => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const section = await openDelivery(page, {
        ...KNOWN,
        role,
        repositoryArchived: archived,
        [read]: held,
      });
      const now = section.getByTestId("delivery-now");
      await expect(now).toContainText("deno check needed jsr.io");
      await expect(
        now.getByRole("button", { name: "Tell Bakery what to change" }),
      ).toBeVisible();
      await expect(now).not.toContainText("Ask an organization administrator");
      await expect(now).not.toContainText("This repository is archived");
      await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
        0,
      );
      release();
      if (after !== null) await expect(now).toContainText(after);
      else {
        await expect(now.getByRole("link", { name: /Allow jsr.io/ }))
          .toBeVisible();
      }
      await expect(now).not.toContainText(
        archived
          ? "Ask an organization administrator"
          : "This repository is archived",
      );
    });
  }

  test("an administrator is offered the link when the hosts list cannot be read", async ({ page }) => {
    const section = await openDelivery(page, {
      ...KNOWN,
      checkHostsRead: "fails",
    });
    await expect(
      section.getByTestId("delivery-now").getByRole("link", {
        name: /Allow jsr.io/,
      }),
    ).toBeVisible();
  });

  test("a developer gets the ask line when the hosts list cannot be read", async ({ page }) => {
    const section = await openDelivery(page, {
      ...KNOWN,
      role: "developer",
      checkHostsRead: "fails",
    });
    await expect(section.getByTestId("delivery-now")).toContainText(
      "Ask an organization administrator to allow it.",
    );
  });

  for (const role of ["admin", "developer"] as const) {
    test(`${role} gets the plain ask line and no link when the task names no repository`, async ({ page }) => {
      await mockRun(page);
      await mockDelivery(page, { ...KNOWN, role });
      await page.route(
        `**/v1/tasks/${id}`,
        (route) => route.fulfill({ json: { ...task, repositoryId: null } }),
      );
      await page.goto(`/tasks/${id}?tool=checks`);
      const now = page.getByTestId("delivery-section").getByTestId(
        "delivery-now",
      );
      await expect(now).toContainText("Ask an organization administrator");
      await expect(now).toContainText("Tell Bakery what to change");
      await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
        0,
      );
    });
  }

  for (const role of ["admin", "developer"] as const) {
    test(`${role} gets the plain ask-an-administrator line and no link when the repository cannot be read`, async ({ page }) => {
      const section = await openDelivery(page, {
        ...KNOWN,
        role,
        repositoryRead: "fails",
      });
      const now = section.getByTestId("delivery-now");
      await expect(now).toContainText(
        "Ask an organization administrator to allow it.",
      );
      await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
        0,
      );
      await expect(
        now.getByRole("button", { name: "Tell Bakery what to change" }),
      ).toBeVisible();
    });
  }

  for (
    const [who, role, scenario] of [
      ["an administrator", "admin", KNOWN],
      ["a developer", "developer", KNOWN],
      ["an administrator with a mixed failure", "admin", MIXED],
      ["a developer with a mixed failure", "developer", MIXED],
    ] as const
  ) {
    test(`${who} on an archived repository is told its hosts cannot be changed and is offered no link`, async ({ page }) => {
      const section = await openDelivery(page, {
        ...scenario,
        role,
        repositoryArchived: true,
      });
      const now = section.getByTestId("delivery-now");
      await expect(now).toContainText("jsr.io");
      await expect(now).toContainText(
        "This repository is archived, so its hosts can't be changed.",
      );
      await expect(now).not.toContainText("Ask an organization administrator");
      await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
        0,
      );
      await expect(
        now.getByRole("link", { name: "Open repository setup" }),
      ).toHaveCount(0);
      await expect(
        now.getByRole("button", { name: "Tell Bakery what to change" }),
      ).toBeVisible();
    });
  }

  test("a developer with a mixed failure is told to ask an administrator and is offered no link", async ({ page }) => {
    const section = await openDelivery(page, { ...MIXED, role: "developer" });
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("2 checks did not pass");
    await expect(now).toContainText("It also needed jsr.io, which is blocked.");
    await expect(now).toContainText(
      "Ask an organization administrator to allow it.",
    );
    await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
      0,
    );
    await expect(
      now.getByRole("button", { name: "Tell Bakery what to change" }),
    ).toBeVisible();
  });

  test("a mixed failure whose blocked host is allowed by now says so and offers no link", async ({ page }) => {
    const section = await openDelivery(page, {
      ...MIXED,
      checkHosts: ["jsr.io"],
    });
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("2 checks did not pass");
    await expect(now).toContainText(
      "jsr.io is allowed now. Run the checks again to use it.",
    );
    await expect(now.getByRole("link", { name: /Allow jsr.io/ })).toHaveCount(
      0,
    );
  });

  test("a mixed failure whose blocked check named no host says it also tried the network", async ({ page }) => {
    const section = await openDelivery(page, {
      ...MIXED,
      checks: [BLOCKED_CHECK, MIXED.checks[1]!],
    });
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("2 checks did not pass");
    await expect(now).toContainText(
      "It also tried to reach the network and was blocked.",
    );
    await expect(now.getByRole("link", { name: "Open repository setup" }))
      .toBeVisible();
  });

  test("two blocked checks share one headline and one link", async ({ page }) => {
    const section = await openDelivery(page, BLOCKED_TWO);
    const now = section.getByTestId("delivery-now");
    await expect(now).toContainText("2 checks needed hosts that are blocked");
    await expect(now.getByRole("link", { name: "Open repository setup" }))
      .toHaveCount(1);
  });
});

for (const role of ["admin", "developer"] as const) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [size, width, height] of STILL_SIZES) {
      test(`still: blocked host, ${role}, ${size} ${scheme}`, async ({ page }) => {
        test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
        test.setTimeout(laneBudgetMs(90_000));
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height });
        await mockRun(page);
        await stubStillsPage(page);
        await mockDelivery(page, { ...KNOWN, role });
        await page.goto(`/tasks/${id}?tool=checks`);
        await expect(page.getByTestId("delivery-section")).toBeVisible();
        await expect(page.getByTestId("delivery-now")).toContainText(
          "deno check needed jsr.io",
        );
        await page.setViewportSize({ width, height: TALL[size] });
        await stillOfSection(
          page,
          `failure-${role}-${
            size === "1440" ? "desktop" : "phone"
          }-${scheme}.png`,
        );
      });
    }
  }
}

for (const [size, width, height] of STILL_SIZES) {
  test(`still: blocked host with another failure, admin, ${size} light`, async ({ page }) => {
    test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
    test.setTimeout(laneBudgetMs(90_000));
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width, height });
    await mockRun(page);
    await stubStillsPage(page);
    await mockDelivery(page, MIXED);
    await page.goto(`/tasks/${id}?tool=checks`);
    await expect(page.getByTestId("delivery-now")).toContainText(
      "It also needed jsr.io, which is blocked.",
    );
    await page.setViewportSize({ width, height: TALL[size] });
    await stillOfSection(
      page,
      `failure-mixed-admin-${size === "1440" ? "desktop" : "phone"}-light.png`,
    );
  });
}

for (const scheme of ["light", "dark"] as const) {
  for (const [size, width, height] of STILL_SIZES) {
    test(`still: blocked host not named, admin, ${size} ${scheme}`, async ({ page }) => {
      test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
      test.setTimeout(laneBudgetMs(90_000));
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      await mockRun(page);
      await stubStillsPage(page);
      await mockDelivery(page, BLOCKED);
      await page.goto(`/tasks/${id}?tool=checks`);
      await expect(page.getByTestId("delivery-now")).toContainText(
        "deno check tried to reach the network",
      );
      await page.setViewportSize({ width, height: TALL[size] });
      await stillOfSection(
        page,
        `failure-unknown-admin-${
          size === "1440" ? "desktop" : "phone"
        }-${scheme}.png`,
      );
    });
  }
}

for (const scheme of ["light", "dark"] as const) {
  for (const [size, width, height] of STILL_SIZES) {
    test(`still: blocked host on an archived repository, admin, ${size} ${scheme}`, async ({ page }) => {
      test.skip(STILLS === undefined, "BAKERY_STILLS_DIR is not set");
      test.setTimeout(laneBudgetMs(90_000));
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height });
      await mockRun(page);
      await stubStillsPage(page);
      await mockDelivery(page, { ...KNOWN, repositoryArchived: true });
      await page.goto(`/tasks/${id}?tool=checks`);
      await expect(page.getByTestId("delivery-now")).toContainText(
        "This repository is archived, so its hosts can't be changed.",
      );
      await page.setViewportSize({ width, height: TALL[size] });
      await stillOfSection(
        page,
        `failure-archived-admin-${
          size === "1440" ? "desktop" : "phone"
        }-${scheme}.png`,
      );
    });
  }
}
