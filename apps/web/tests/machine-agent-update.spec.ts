import { expect, type Page, test } from "@playwright/test";
import { still } from "./helpers/stills.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

const MACHINE_ID = "00000000-0000-4000-8000-0000000000a1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

type Operation = {
  phase:
    | "waiting_for_idle"
    | "applying"
    | "failed"
    | "needs_attention"
    | "canceled";
  targetVersion: string;
  result: Record<string, unknown> | null;
};

type World = {
  role: "admin" | "developer";
  external: boolean;
  operations: Operation[];
  creates: Record<string, unknown>[];
  cancels: string[];
  patches: { body: Record<string, unknown>; ifMatch: string | undefined }[];
  autoUpdate: boolean;
  settingsVersion: number;
  staleOnce: boolean;
};

const world = (over: Partial<World> = {}): World => ({
  role: "admin",
  external: false,
  operations: [],
  creates: [],
  cancels: [],
  patches: [],
  autoUpdate: false,
  settingsVersion: 1,
  staleOnce: false,
  ...over,
});

const problem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: `https://bakery.example/problems/${code.toLowerCase()}`,
    title: code,
    status,
    code,
    retryable: false,
    detail: code,
    requestId: "00000000-0000-4000-8000-00000000f001",
    traceId: "00000000000000000000000000000001",
  }),
});

const operationWire = (operation: Operation, index: number) => ({
  id: `00000000-0000-4000-8000-00000000e${String(index).padStart(3, "0")}`,
  workerHostId: MACHINE_ID,
  verb: "update_component",
  trigger: "manual",
  componentKey: "harness.claude",
  targetVersion: operation.targetVersion,
  targetDigest: null,
  requestedBy: "00000000-0000-4000-8000-0000000000a2",
  expectedInventoryRevision: 1,
  expectedCredentialGeneration: 1,
  capturedDesiredMode: "accepting",
  phase: operation.phase,
  deadlineAt: inMinutes(30),
  expiresAt: inMinutes(60),
  result: operation.result,
  createdAt: new Date(Date.now() - 60_000 + index).toISOString(),
  updatedAt: new Date(Date.now() - 60_000 + index).toISOString(),
  version: 1,
});

const agentWire = (w: World) => ({
  agentKey: "claude_code",
  displayName: "Claude Code",
  source: "builtin",
  version: "1.0.0",
  latestVersion: "1.1.0",
  support: "supported",
  supportedRange: ">=1.0.0",
  signIn: "signed_in",
  status: "update_available",
  features: { steering: true, toolGateway: true, usage: true },
  enabled: true,
  position: 1,
  isDefault: true,
  autoUpdate: w.autoUpdate,
  autoUpdateSetBy: null,
  autoUpdateSetAt: null,
  lastDetectedAt: "2026-01-01T00:00:00.000Z",
  settingsVersion: w.settingsVersion,
});

async function open(page: Page, w: World) {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: w.role,
        capabilities: [],
      })),
  );
  await page.route(
    "**/v1/model-provider-accounts**",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(`**/v1/workers/${MACHINE_ID}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path.endsWith("/dispatch-blockers")) {
      return route.fulfill(json({
        workerHostId: MACHINE_ID,
        reason: null,
        connectivity: "online",
        allBlocked: false,
        blockedCapabilities: [],
        failedChecks: [],
        credentialGeneration: 1,
        inventoryRevision: 1,
        meteredModelReady: false,
      }));
    }
    if (path.endsWith("/components")) {
      return route.fulfill(json({
        items: [{
          id: "00000000-0000-4000-8000-0000000000c0",
          componentKey: "harness.claude",
          paymentMethods: ["subscription", "api_metered"],
          kind: "harness",
          actualVersion: "1.0.0",
          actualDigest: null,
          installOwner: w.external ? "external" : "bakery",
          adapterVersion: "1",
          availableVersion: "1.1.0",
          channel: null,
          observedAt: "2026-01-01T00:00:00.000Z",
          maintenanceSupport: null,
          agentKey: "claude_code",
          signIn: "signed_in",
          support: "supported",
          supportedRange: ">=1.0.0",
        }],
        nextCursor: null,
      }));
    }
    const canceled = path.match(/\/maintenance\/([^/]+)\/cancellations$/);
    if (canceled && method === "POST") {
      w.cancels.push(canceled[1]!);
      const index = w.operations.findIndex((_, at) =>
        operationWire(w.operations[at]!, at).id === canceled[1]
      );
      w.operations[index]!.phase = "canceled";
      w.operations[index]!.result = { reason: "operator_canceled" };
      return route.fulfill(json(operationWire(w.operations[index]!, index)));
    }
    if (path.endsWith("/maintenance") && method === "POST") {
      const open = w.operations.some((operation) =>
        ["waiting_for_idle", "applying", "needs_attention"].includes(
          operation.phase,
        )
      );
      if (open) {
        return route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/state_conflict",
            title: "STATE_CONFLICT",
            status: 409,
            code: "STATE_CONFLICT",
            retryable: false,
            detail: "maintenance_in_progress",
            requestId: "00000000-0000-4000-8000-00000000f002",
            traceId: "00000000000000000000000000000002",
          }),
        });
      }
      const body = route.request().postDataJSON() as Record<string, unknown>;
      w.creates.push(body);
      w.operations.push({
        phase: "waiting_for_idle",
        targetVersion: String(body.targetVersion),
        result: null,
      });
      return route.fulfill(
        json(operationWire(w.operations.at(-1)!, w.operations.length - 1), 201),
      );
    }
    if (path.endsWith("/maintenance")) {
      return route.fulfill(json({
        items: w.operations.map(operationWire).reverse(),
        nextCursor: null,
      }));
    }
    if (path.endsWith("/agents/claude_code") && method === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      w.patches.push({
        body,
        ifMatch: route.request().headers()["if-match"],
      });
      if (w.staleOnce) {
        w.staleOnce = false;
        w.autoUpdate = true;
        w.settingsVersion += 1;
        return route.fulfill(problem(412, "PRECONDITION_FAILED"));
      }
      w.autoUpdate = body.autoUpdate === true;
      w.settingsVersion += 1;
      return route.fulfill(json(agentWire(w)));
    }
    if (path.endsWith("/agents")) {
      return route.fulfill(json({ items: [agentWire(w)], nextCursor: null }));
    }
    return route.fulfill(json({ items: [], nextCursor: null }));
  });
  await page.route(
    (url) => url.pathname === `/v1/workers/${MACHINE_ID}`,
    (route) =>
      route.fulfill(json({
        id: MACHINE_ID,
        principalId: "00000000-0000-4000-8000-0000000000a2",
        name: "fixture-host",
        os: "linux",
        architecture: "x86_64",
        capabilities: ["git", "shell", "web", "model", "claude"],
        toolchainVersions: {},
        slots: 2,
        status: "online",
        desiredMode: "accepting",
        connectivity: "online",
        readiness: "ready",
        readinessReason: null,
        failedCheckIds: [],
        lastHeartbeatAt: new Date().toISOString(),
        activeAttemptCount: 0,
        credentialGeneration: 1,
        archivedAt: null,
        cleanup: {
          state: "not_requested",
          requestedAt: null,
          confirmedAt: null,
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        version: 1,
      })),
  );
  await page.goto(`/machines/${MACHINE_ID}`);
}

const row = (page: Page) => page.getByTestId("coding-agent-claude");
const menu = (page: Page) =>
  page.getByRole("button", { name: "More for Claude Code" });
const confirm = (page: Page) => page.getByRole("alertdialog");

test.describe("updating a coding agent from its row", () => {
  test("Update asks first, then the row says it is waiting for the agent to be idle", async ({ page }) => {
    const w = world();
    await open(page, w);
    await expect(row(page).getByText("Update available", { exact: true }))
      .toBeVisible();
    await expect(row(page)).toContainText("1.1.0 is out");
    await still(page, "agent-update-available");
    await row(page).getByRole("button", { name: "Update", exact: true })
      .click();
    await expect(confirm(page)).toContainText("Update Claude Code to 1.1.0?");
    await expect(confirm(page)).toContainText(
      "If Claude Code is still busy after 30 minutes, nothing changes and you can try again.",
    );
    expect(w.creates).toEqual([]);
    await confirm(page).getByRole("button", { name: "Update", exact: true })
      .click();
    await expect(row(page).getByText("Updating", { exact: true }))
      .toBeVisible();
    await expect(row(page)).toContainText(
      "Installs 1.1.0 once Claude Code work here finishes.",
    );
    await expect(row(page).getByRole("button", { name: "Update", exact: true }))
      .toHaveCount(0);
    expect(w.creates).toEqual([
      expect.objectContaining({
        verb: "update_component",
        componentKey: "harness.claude",
        targetVersion: "1.1.0",
      }),
    ]);
    await still(page, "agent-update-waiting");
  });

  test("an agent installed outside Bakery says so before it is updated", async ({ page }) => {
    await open(page, world({ external: true }));
    await row(page).getByRole("button", { name: "Update", exact: true })
      .click();
    await expect(confirm(page)).toContainText(
      "Claude Code was installed on this machine without Bakery.",
    );
  });

  test("a running update reads Installing", async ({ page }) => {
    await open(
      page,
      world({
        operations: [{
          phase: "applying",
          targetVersion: "1.1.0",
          result: null,
        }],
      }),
    );
    await expect(row(page)).toContainText("Installing 1.1.0…");
    await expect(row(page).getByRole("button", { name: "Update", exact: true }))
      .toHaveCount(0);
  });

  test("a failed update says why, the agent still takes work, and Try again asks again", async ({ page }) => {
    await open(
      page,
      world({
        operations: [{
          phase: "failed",
          targetVersion: "1.1.0",
          result: { reason: "update_failed", diagnostic: "disk full" },
        }],
      }),
    );
    await expect(row(page).getByText("Update failed", { exact: true }))
      .toBeVisible();
    await expect(row(page)).toContainText(
      "The updater stopped: disk full. Claude Code still takes work.",
    );
    await still(page, "agent-update-failed");
    await row(page).getByRole("button", { name: "Try again", exact: true })
      .click();
    await expect(confirm(page)).toContainText("Update Claude Code to 1.1.0?");
  });

  test("Try again on an update that waited too long cancels it and starts a new one", async ({ page }) => {
    const w = world({
      operations: [{
        phase: "needs_attention",
        targetVersion: "1.1.0",
        result: { reason: "idle_wait_exceeded" },
      }],
    });
    await open(page, w);
    await expect(row(page)).toContainText(
      "Claude Code was still busy after 30 minutes, so nothing changed.",
    );
    await row(page).getByRole("button", { name: "Try again", exact: true })
      .click();
    await expect(confirm(page)).toContainText("Update Claude Code to 1.1.0?");
    await expect(confirm(page)).toContainText(
      "Bakery cancels the stuck update and starts a new one.",
    );
    expect(w.cancels).toEqual([]);
    await still(page, "agent-update-stuck-try-again");
    await confirm(page).getByRole("button", { name: "Update", exact: true })
      .click();
    await expect(row(page).getByText("Updating", { exact: true }))
      .toBeVisible();
    expect(w.cancels).toHaveLength(1);
    expect(w.creates).toEqual([
      expect.objectContaining({
        verb: "update_component",
        targetVersion: "1.1.0",
      }),
    ]);
  });

  test("a developer sees the state but gets no Update and no menu", async ({ page }) => {
    await open(page, world({ role: "developer" }));
    await expect(row(page).getByText("Update available", { exact: true }))
      .toBeVisible();
    await expect(row(page).getByRole("button", { name: "Update", exact: true }))
      .toHaveCount(0);
    await expect(menu(page)).toHaveCount(0);
  });
});

test.describe("letting Bakery update an agent by itself", () => {
  test("turning it on asks first and the row then says so; turning it off is at once", async ({ page }) => {
    const w = world();
    await open(page, w);
    await menu(page).click();
    await page.getByRole("button", { name: "Update by itself when idle" })
      .click();
    await expect(confirm(page)).toContainText(
      "Let Bakery update Claude Code by itself?",
    );
    expect(w.patches).toEqual([]);
    await confirm(page).getByRole("button", { name: "Turn on", exact: true })
      .click();
    await expect(row(page)).toContainText("Updates by itself when idle");
    expect(w.patches).toEqual([
      { body: { autoUpdate: true }, ifMatch: '"v1"' },
    ]);
    await still(page, "agent-auto-update-on");
    await menu(page).click();
    await page.getByRole("button", { name: "Update by itself when idle" })
      .click();
    await expect(
      page.getByText("Claude Code no longer updates by itself here."),
    )
      .toBeVisible();
    await expect(row(page)).not.toContainText("Updates by itself when idle");
    expect(w.patches.at(-1)?.body).toEqual({ autoUpdate: false });
    await still(page, "agent-auto-update-off");
  });

  test("a change made by someone else is reported and the latest is shown", async ({ page }) => {
    const w = world({ staleOnce: true });
    await open(page, w);
    await menu(page).click();
    await page.getByRole("button", { name: "Update by itself when idle" })
      .click();
    await confirm(page).getByRole("button", { name: "Turn on", exact: true })
      .click();
    await expect(
      page.getByText(
        "Someone else changed these coding agents. The latest is shown.",
      ),
    ).toBeVisible();
    await expect(row(page)).toContainText("Updates by itself when idle");
  });
});
