import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Request, test } from "@playwright/test";
import { expectBackSkipsDeadEnd } from "./helpers/dead-end.ts";
import { shot } from "./helpers/real-api.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { openMachineSection, sectionEntry } from "./helpers/machine-tabs.ts";

// #70 part C1: the machine page says what is wrong in one banner with its one
// fix, offers the mode control and Retire to administrators, and groups the
// failed checks with a sentence for each.

const MACHINE_ID = "00000000-0000-4000-8000-0000000000a1";
const REPAIR_ID = "00000000-0000-4000-8000-0000000000e7";
const REPAIR_CODE = "fixture-repair-code-0001";

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

type Facts = {
  status: "online" | "offline" | "draining" | "revoked";
  desiredMode: "accepting" | "paused" | "draining" | "revoked";
  connectivity: "online" | "stale" | "offline";
  readiness: "ready" | "checking" | "needs_attention";
  readinessReason: string | null;
  failedCheckIds: string[];
  version: number;
  unsettledAttemptCount?: number;
  activeAttemptCount?: number;
};

type Fixture = {
  facts: Facts;
  allBlocked: boolean;
  blockedCapabilities: string[];
  failedChecks: { checkId: string; reason: string | null }[];
  patches: Request[];
  revokes: Request[];
  repairs: Request[];
  /** What a read of the re-pair setup says. */
  repairState: "pending" | "consumed" | "expired";
  pendingRepair: boolean;
  cancels: number;
  /** The next update is refused with this status. */
  refuseWith: number | null;
  /** The machine's system and processor. */
  system: { os: string; architecture: string };
  components?: Record<string, unknown>[];
  checks?: Record<string, unknown>[];
  retirement?: Record<string, unknown> | null;
  capabilities?: string[];
  operations: Record<string, unknown>[];
  changes: Request[];
  operationCancels: Request[];
  changeRefusal: number | null;
  maintenanceReads: number;
  maintenanceReadFails: boolean;
  /** Worker build facts: a machine behind the server and what it waits for. */
  workerBuild?: Record<string, unknown>;
};

function fixture(
  facts: Partial<Facts> = {},
  more: Partial<Fixture> = {},
): Fixture {
  return {
    facts: {
      status: "online",
      desiredMode: "accepting",
      connectivity: "online",
      readiness: "ready",
      readinessReason: null,
      failedCheckIds: [],
      version: 1,
      ...facts,
    },
    allBlocked: false,
    blockedCapabilities: [],
    failedChecks: [],
    patches: [],
    revokes: [],
    repairs: [],
    repairState: "pending",
    pendingRepair: false,
    cancels: 0,
    refuseWith: null,
    operations: [],
    changes: [],
    operationCancels: [],
    changeRefusal: null,
    maintenanceReads: 0,
    maintenanceReadFails: false,
    // The server stores x86_64 as x64: that is what a real machine carries.
    system: { os: "linux", architecture: "x64" },
    ...more,
  };
}

async function open(
  page: Page,
  f: Fixture,
  role: "admin" | "developer" = "admin",
) {
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role,
        capabilities: [],
      })),
  );
  const reason = () => {
    const { desiredMode, status, connectivity, readiness } = f.facts;
    if (status === "revoked" || desiredMode === "revoked") return "revoked";
    if (connectivity === "offline") return "offline";
    if (connectivity === "stale") return "stale";
    if (readiness === "needs_attention") return "check_failed";
    if (desiredMode === "paused") return "paused";
    if (desiredMode === "draining") return "draining";
    return null;
  };
  await page.route(`**/v1/workers/${MACHINE_ID}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/dispatch-blockers")) {
      return route.fulfill(json({
        workerHostId: MACHINE_ID,
        reason: reason(),
        connectivity: f.facts.connectivity,
        allBlocked: f.allBlocked,
        blockedCapabilities: f.blockedCapabilities,
        failedChecks: f.failedChecks,
        credentialGeneration: 1,
        inventoryRevision: 1,
        meteredModelReady: false,
      }));
    }
    if (path.endsWith("/components")) {
      return route.fulfill(
        json({ items: f.components ?? [], nextCursor: null }),
      );
    }
    if (path.endsWith("/maintenance")) {
      if (route.request().method() !== "POST") {
        f.maintenanceReads += 1;
        if (f.maintenanceReadFails) {
          return route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://bakery.example/problems/x",
              title: "x",
              status: 500,
              code: "INTERNAL",
              retryable: false,
              requestId: "00000000-0000-4000-8000-00000000f004",
              traceId: "00000000000000000000000000000004",
            }),
          });
        }
        return route.fulfill(json({ items: f.operations, nextCursor: null }));
      }
      f.changes.push(route.request());
      if (f.changeRefusal !== null) {
        const status = f.changeRefusal;
        return route.fulfill({
          status,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/x",
            title: "x",
            status,
            code: "STATE_CONFLICT",
            retryable: false,
            detail: "maintenance_in_progress",
            requestId: "00000000-0000-4000-8000-00000000f003",
            traceId: "00000000000000000000000000000003",
          }),
        });
      }
      const wanted = route.request().postDataJSON() as {
        componentKey: string;
        targetVersion: string;
      };
      const created = operation({
        componentKey: wanted.componentKey,
        targetVersion: wanted.targetVersion,
      });
      f.operations = [created, ...f.operations];
      return route.fulfill(json(created, 201));
    }
    if (path.endsWith("/cancellations")) {
      f.operationCancels.push(route.request());
      f.operations = f.operations.map((item, index) =>
        index === 0 ? { ...item, phase: "canceled" } : item
      );
      return route.fulfill(json(f.operations[0]));
    }
    return route.fulfill(json({ items: [], nextCursor: null }));
  });
  await page.route(
    (url) => url.pathname === `/v1/workers/${MACHINE_ID}/enrollments`,
    (route) => {
      f.repairs.push(route.request());
      if (f.pendingRepair) {
        return route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.example/problems/x",
            title: "x",
            status: 409,
            code: "STATE_CONFLICT",
            retryable: false,
            detail: "A repair code is already pending.",
            requestId: "00000000-0000-4000-8000-00000000f002",
            traceId: "00000000000000000000000000000002",
          }),
        });
      }
      return route.fulfill(json({
        enrollmentId: REPAIR_ID,
        enrollmentToken: REPAIR_CODE,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        linkCode: "REPA-IR01",
        workerReleaseState: "published",
        workerRelease: "0.1.0-rc.1",
        command:
          "npx -y http://127.0.0.1/v1/worker/link.tgz link --server http://127.0.0.1 --code REPA-IR01",
      }, 201));
    },
  );
  await page.route(
    (url) => url.pathname === "/v1/worker-enrollments",
    (route) =>
      route.fulfill(json({
        items: f.pendingRepair
          ? [{
            enrollmentId: REPAIR_ID,
            state: "pending",
            name: "fixture-host",
            os: "linux",
            architecture: "x64",
            capabilities: ["git", "claude"],
            slots: 2,
            expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            consumedAt: null,
            canceledAt: null,
            workerHostId: null,
            replacementOfId: null,
            targetWorkerHostId: MACHINE_ID,
            version: 1,
          }]
          : [],
        nextCursor: null,
      })),
  );
  await page.route(
    (url) => url.pathname === `/v1/worker-enrollments/${REPAIR_ID}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        f.pendingRepair = false;
        f.cancels += 1;
        return route.fulfill(json({
          enrollmentId: REPAIR_ID,
          organizationId: MOCK_ORGANIZATION_ID,
          state: "canceled",
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          workerHostId: null,
          worker: null,
          version: 2,
          snapshotCursor: null,
        }));
      }
      return route.fulfill(json({
        enrollmentId: REPAIR_ID,
        organizationId: MOCK_ORGANIZATION_ID,
        state: f.repairState,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        workerHostId: f.repairState === "consumed" ? MACHINE_ID : null,
        worker: null,
        version: 1,
        snapshotCursor: null,
      }));
    },
  );
  await page.route(
    (url) => url.pathname === `/v1/workers/${MACHINE_ID}/revocations`,
    (route) => {
      f.revokes.push(route.request());
      f.facts = {
        ...f.facts,
        status: "revoked",
        desiredMode: "revoked",
        version: f.facts.version + 1,
      };
      return route.fulfill(json(worker(f)));
    },
  );
  await page.route(
    (url) => url.pathname === `/v1/workers/${MACHINE_ID}`,
    (route) => {
      if (route.request().method() === "PATCH") {
        f.patches.push(route.request());
        if (f.refuseWith !== null) {
          const status = f.refuseWith;
          f.refuseWith = null;
          return route.fulfill({
            status,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://bakery.example/problems/x",
              title: "x",
              status,
              code: status === 412 ? "PRECONDITION_FAILED" : "STATE_CONFLICT",
              retryable: false,
              detail: "The machine changed.",
              requestId: "00000000-0000-4000-8000-00000000f001",
              traceId: "00000000000000000000000000000001",
            }),
          });
        }
        const wanted =
          (route.request().postDataJSON() as { status: Facts["status"] })
            .status;
        f.facts = {
          ...f.facts,
          status: wanted,
          desiredMode: wanted === "online"
            ? "accepting"
            : wanted === "offline"
            ? "paused"
            : "draining",
          version: f.facts.version + 1,
        };
      }
      return route.fulfill(json(worker(f)));
    },
  );
  await page.goto(`/machines/${MACHINE_ID}`);
}

const OPERATION_ID = "00000000-0000-4000-8000-0000000000b1";

function operation(fields: Record<string, unknown> = {}) {
  return {
    id: OPERATION_ID,
    workerHostId: MACHINE_ID,
    verb: "update_component",
    trigger: "manual",
    componentKey: "worker-supervisor",
    targetVersion: "3.1.0",
    targetDigest: null,
    requestedBy: "00000000-0000-4000-8000-0000000000a3",
    expectedInventoryRevision: 1,
    expectedCredentialGeneration: 1,
    capturedDesiredMode: "accepting",
    phase: "queued",
    deadlineAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    result: null,
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
    version: 1,
    ...fields,
  };
}

function softwareComponent(
  componentKey: string,
  kind: string,
  actualVersion: string,
  installOwner: string,
  availableVersion: string | null = null,
) {
  return {
    id: crypto.randomUUID(),
    componentKey,
    paymentMethods: ["subscription"],
    kind,
    actualVersion,
    actualDigest: null,
    installOwner,
    adapterVersion: "1",
    availableVersion,
    channel: null,
    observedAt: "2026-01-01T00:00:00.000Z",
    maintenanceSupport: null,
  };
}

function worker(f: Fixture) {
  return {
    ...(f.checks ? { checks: f.checks } : {}),
    ...(f.retirement === undefined ? {} : { retirement: f.retirement }),
    id: MACHINE_ID,
    principalId: "00000000-0000-4000-8000-0000000000a2",
    name: "fixture-host",
    os: f.system.os,
    architecture: f.system.architecture,
    capabilities: f.capabilities ?? ["git", "shell", "web", "model", "claude"],
    toolchainVersions: {},
    slots: 2,
    status: f.facts.status,
    desiredMode: f.facts.desiredMode,
    connectivity: f.facts.connectivity,
    readiness: f.facts.readiness,
    readinessReason: f.facts.readinessReason,
    failedCheckIds: f.facts.failedCheckIds,
    ...(f.facts.unsettledAttemptCount === undefined
      ? {}
      : { unsettledAttemptCount: f.facts.unsettledAttemptCount }),
    lastHeartbeatAt: "2026-01-01T00:00:00.000Z",
    activeAttemptCount: f.facts.activeAttemptCount ??
      Math.min(f.facts.unsettledAttemptCount ?? 0, 2),
    credentialGeneration: 1,
    archivedAt: null,
    cleanup: { state: "not_requested", requestedAt: null, confirmedAt: null },
    ...(f.workerBuild ?? {}),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    version: f.facts.version,
  };
}

const banner = (page: Page) => page.getByTestId("machine-problem-banner");
const setUpAgain = (page: Page) =>
  page.getByTestId("machine-detail-page").getByRole("button", {
    name: "Set up again",
  });
const openChecks = async (page: Page) => {
  await openMachineSection(page, "Checks and software");
};

test.describe("machine page: states", () => {
  test("an address that cannot name a machine shows not found, not a connection problem", async ({ page }) => {
    await open(page, fixture());
    await page.goto("/machines/not-a-uuid");
    await expect(
      page.getByRole("heading", { name: "This machine was not found" }),
    ).toBeVisible();
    await expect(page.getByText(/check your connection/i)).toHaveCount(0);
    await page.getByRole("button", { name: "Back to machines" }).click();
    await expect(page).toHaveURL(/\/machines$/);
    await expectBackSkipsDeadEnd(page, /not-a-uuid/);
  });
  test("offline keeps the last data, says when it was read and disables changes", async ({ page, context }) => {
    await open(page, fixture());
    await expect(page.getByTestId("machine-about")).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByText(/You are offline\. Last updated /))
      .toBeVisible();
    for (const mode of ["Taking work", "Paused", "Drain"]) {
      await expect(page.getByRole("radio", { name: mode })).toBeDisabled();
    }
    await expect(
      page.getByRole("button", { name: "Retire this machine" }).first(),
    ).toBeDisabled();
    await expect(page.getByTestId("machine-about")).toBeVisible();
    await shot(page, "machine-page-offline-last-updated");
  });

  test("a retire dialog left open cannot act offline", async ({ page, context }) => {
    await open(page, fixture());
    await page.getByRole("button", { name: "Retire this machine" }).first()
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("button", { name: "Retire now" }))
      .toBeEnabled();
    await expect(dialog).not.toContainText("You are offline.");
    await context.setOffline(true);
    await expect(dialog).toContainText("You are offline.");
    for (const name of ["Retire now", "Drain instead"]) {
      await expect(dialog.getByRole("button", { name })).toBeDisabled();
    }
    await expect(dialog.getByRole("button", { name: "Cancel" }))
      .toBeEnabled();
    await shot(page, "machine-page-retire-offline", [], { windowOnly: true });
  });

  test("offline still opens the checks", async ({ page, context }) => {
    await open(
      page,
      fixture(
        {
          readiness: "needs_attention",
          readinessReason: "check_failed",
          failedCheckIds: ["capability:git"],
        },
        {
          blockedCapabilities: ["git"],
          failedChecks: [{ checkId: "capability:git", reason: "git missing" }],
        },
      ),
    );
    await expect(banner(page)).toContainText("1 check failed.");
    await context.setOffline(true);
    await expect(page.getByText(/You are offline\. Last updated /))
      .toBeVisible();
    await expect(banner(page).getByRole("button", { name: "See the checks" }))
      .toBeEnabled();
  });

  test("loading shows placeholder rows, not a banner", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open(page, fixture());
    await expect(page.getByTestId("machine-about")).toBeVisible();
    await page.route(
      (url) => url.pathname === `/v1/workers/${MACHINE_ID}`,
      async (route) => {
        await held;
        await route.fallback();
      },
    );
    await page.reload();
    const loading = page.getByRole("status", { name: "Loading machine data…" });
    await expect(loading).toBeVisible();
    await expect(loading.locator("[data-slot=skeleton]"))
      .toHaveCount(3);
    await expect(page.getByTestId("machine-detail-page"))
      .not.toContainText(MACHINE_ID);
    await shot(page, "machine-page-loading");
    release();
    await expect(loading).toHaveCount(0);
  });

  test("a person without access to machines is told so, with no page behind it", async ({ page }) => {
    await open(page, fixture());
    await expect(page.getByTestId("machine-about")).toBeVisible();
    await page.route(
      (url) => url.pathname === `/v1/workers/${MACHINE_ID}`,
      (route) =>
        route.fulfill({
          status: 403,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "about:blank",
            title: "Forbidden",
            status: 403,
            code: "AUTH_FORBIDDEN",
            detail: "Refused.",
          }),
        }),
    );
    await page.reload();
    await expect(page.getByTestId("no-access")).toContainText(
      "You don’t have access to Machines",
    );
    await expect(page.getByTestId("machine-about")).toHaveCount(0);
    await shot(page, "machine-page-no-access");
  });

  test("a long check reason is clamped and can be shown whole", async ({ page }) => {
    const reason = Array.from(
      { length: 40 },
      (_, line) => `line ${line + 1}: git exited with a long explanation`,
    ).join("\n");
    await open(
      page,
      fixture(
        {
          readiness: "needs_attention",
          readinessReason: "check_failed",
          failedCheckIds: ["capability:git"],
        },
        {
          blockedCapabilities: ["git"],
          failedChecks: [{ checkId: "capability:git", reason }],
        },
      ),
    );
    await openChecks(page);
    const more = page.getByRole("button", { name: "Show more" });
    await expect(more).toBeVisible();
    await shot(page, "machine-page-check-reason-clamped");
    await more.click();
    await expect(page.getByRole("button", { name: "Show less" }))
      .toBeVisible();
    await expect(page.getByTestId("machine-checks")).toContainText("line 40:");
  });
});

test.describe("machine page: the one banner", () => {
  const cases: readonly {
    name: string;
    facts: Partial<Facts>;
    title: string;
    body: string | null;
    fix: string | null;
    tone: "information" | "warning" | "error";
  }[] = [
    {
      name: "offline",
      facts: { connectivity: "offline" },
      title: "Bakery cannot reach it.",
      body: "Check that the machine is on and the Bakery worker is running.",
      fix: null,
      tone: "warning",
    },
    {
      name: "not responding",
      facts: { connectivity: "stale" },
      title: "It has stopped answering Bakery.",
      body: "Work is not sent to it until it answers again.",
      fix: null,
      tone: "warning",
    },
    {
      // Someone chose it: nothing is wrong, so it is information, not amber.
      name: "paused",
      facts: { status: "offline", desiredMode: "paused" },
      title: "It takes no new work until someone resumes it.",
      body: "It keeps the work it has.",
      fix: "Resume",
      tone: "information",
    },
    {
      name: "finishing up",
      facts: { status: "draining", desiredMode: "draining" },
      title: "It takes no new work and stops once its current work is done.",
      body: null,
      fix: "Resume",
      tone: "information",
    },
  ];
  for (const item of cases) {
    test(`${item.name}: what is wrong, and the one fix that exists`, async ({ page }) => {
      await open(page, fixture(item.facts));
      const detail = page.getByTestId("machine-detail-page");
      await expect(detail).toBeVisible();
      await expect(banner(page)).toContainText(item.title);
      if (item.body) await expect(banner(page)).toContainText(item.body);
      // The time it was last seen is in the header line, not in the banner.
      await expect(banner(page)).not.toContainText("Last seen");
      await expect(banner(page)).toHaveAttribute("data-variant", item.tone);
      // The status is the banner (the badge only when there is no banner): not again in the line under the name.
      await expect(detail.getByText(/· (Online|Offline|Not responding) ·/))
        .toHaveCount(0);
      if (item.fix) {
        await expect(banner(page).getByRole("button")).toHaveText(item.fix);
      } else {
        await expect(banner(page).getByRole("button")).toHaveCount(0);
      }
      // The old gate wording is gone.
      await expect(
        detail.getByText(/Dispatch blocked|Credential revoked|Heartbeat stale/),
      )
        .toHaveCount(0);
      await shot(page, `machine-page-${item.name.replaceAll(" ", "-")}`);
    });
  }

  test("a machine with nothing wrong has no banner and says so about its checks", async ({ page }) => {
    await open(page, fixture());
    const detail = page.getByTestId("machine-detail-page");
    await openChecks(page);
    await expect(detail.getByText("No failed checks reported.")).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await openMachineSection(page, "Overview");
    // One section about the machine, one line each: no section per fact.
    const about = page.getByTestId("machine-about");
    await expect(about.getByRole("heading", { name: "About this machine" }))
      .toBeVisible();
    await expect(about).toContainText("System");
    await expect(about).toContainText("Linux");
    await expect(about).toContainText("Processor");
    await expect(about).toContainText("x86_64");
    await expect(about).toContainText("Tasks at once");
    // Nothing reported, nothing drawn: no Software row and no "none" line.
    await expect(about).not.toContainText("Software");
    await expect(about).not.toContainText("No software has been reported.");
    // With no problem banner the state is the header badge.
    await expect(detail.locator('[data-ui-component="badge"]').first())
      .toBeVisible();
    await expect(detail.getByRole("heading", { name: "Capacity" })).toHaveCount(
      0,
    );
    await expect(detail.getByText("Linux · x86_64", { exact: true }))
      .toBeVisible();
    await expect(detail.getByText("Last check-in")).toBeVisible();
    await expect(detail.getByRole("heading", { name: "Coding agents" }))
      .toBeVisible();
    // The agent banner says why it cannot be signed in yet; the row keeps its badge.
    await expect(detail.getByTestId("agent-banner")).toContainText(
      "Bakery has not heard from Claude Code on this machine yet.",
    );
    await expect(detail.getByTestId("coding-agent-claude")).toContainText(
      "Checking",
    );
    await expect(detail.getByTestId("coding-agent-claude")).not.toContainText(
      "has not heard",
    );
    await expect(detail.getByText(/Provider bindings|provider bindings/))
      .toHaveCount(0);
    await shot(page, "machine-page-ready");
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
  });

  test("Checks and software lists what is installed and whether an update is available", async ({ page }) => {
    const component = (
      componentKey: string,
      kind: string,
      actualVersion: string,
      installOwner: string,
      availableVersion: string | null = null,
    ) => ({
      id: crypto.randomUUID(),
      componentKey,
      paymentMethods: ["subscription"],
      kind,
      actualVersion,
      actualDigest: null,
      installOwner,
      adapterVersion: "1",
      availableVersion,
      channel: null,
      observedAt: "2026-01-01T00:00:00.000Z",
      maintenanceSupport: null,
    });
    await open(
      page,
      fixture({}, {
        components: [
          component("harness.claude", "harness", "1.2.0", "external", "1.3.0"),
          component("worker-supervisor", "worker", "3.0.0", "bakery", "3.0.0"),
          component("git", "toolchain", "2.40.0", "external"),
          component("node", "toolchain", "24.0.0", "bakery"),
        ],
      }),
    );
    await openChecks(page);
    const software = page.getByTestId("machine-software");
    await expect(software.getByRole("heading", { name: "Software" }))
      .toBeVisible();
    await expect(software).toContainText(
      "Bakery updates only the software it installed.",
    );
    const phone = (page.viewportSize()?.width ?? 1440) < 600;
    const table = software.getByRole("table");
    if (phone) {
      await expect(table).toHaveCount(0);
      const clipped = await software.getByRole("listitem").evaluateAll((
        items,
      ) => items.filter((item) => item.scrollWidth > item.clientWidth).length);
      expect(clipped).toBe(0);
    } else {
      await expect(table.getByRole("columnheader")).toHaveText([
        "Software",
        "Kind",
        "Version",
        "Installed by",
        "Update",
      ]);
    }
    const rowOf = (text: string) =>
      phone
        ? software.getByRole("listitem").filter({ hasText: text })
        : table.getByRole("row").filter({ hasText: text });
    const claude = rowOf("Claude Code");
    await expect(claude).toContainText("Coding agent");
    await expect(claude).toContainText("Already on the machine");
    await expect(claude).toContainText("Updated on the machine");
    await expect(claude).not.toContainText("1.3.0 is available");
    await expect(rowOf("worker-supervisor")).toContainText("Up to date");
    await expect(rowOf("git")).toContainText("Updated on the machine");
    await expect(rowOf("node")).toContainText("Not reported");
    await expect(software.getByRole("button", { name: /^Update / }))
      .toHaveCount(
        0,
      );
    await expect(page.getByTestId("machine-about")).toHaveCount(0);
    await shot(page, "machine-page-software");
  });

  test("failed checks: what stops the machine, what stops only some work, and the machine's own reason", async ({ page }) => {
    await open(
      page,
      fixture(
        {
          readiness: "needs_attention",
          readinessReason: "check_failed",
          failedCheckIds: [
            "disk_threshold",
            "capability:model",
            "mystery_check",
          ],
        },
        {
          allBlocked: true,
          blockedCapabilities: ["model"],
          failedChecks: [
            { checkId: "capability:model", reason: "claude: not signed in" },
            { checkId: "disk_threshold", reason: "free space 2% (limit 10%)" },
            { checkId: "mystery_check", reason: null },
          ],
        },
      ),
    );
    await expect(banner(page)).toContainText("3 checks failed.");
    await expect(banner(page)).toContainText(
      "This machine cannot take any work until this is fixed.",
    );
    await expect(banner(page).getByRole("button")).toHaveText("See the checks");
    await expect(banner(page)).not.toContainText("See the checks below.");
    await banner(page).getByRole("button").click();
    await expect(page).toHaveURL(/\/machines\/[^/]+\/checks/);
    const checks = page.getByTestId("machine-checks");
    await expect(
      checks.getByRole("heading", { name: "Checks", exact: true }),
    ).toBeFocused();
    // Each failed check is marked on its own row.
    await expect(checks.getByText("Failed", { exact: true })).toHaveCount(3);
    await expect(checks.getByRole("heading", { name: "This machine" }))
      .toBeVisible();
    await expect(checks.getByRole("heading", { name: "What it can do" }))
      .toBeVisible();
    await expect(checks.getByRole("heading", { name: "Other checks" }))
      .toBeVisible();
    // Named, explained, and the machine's own reason as it gave it.
    await expect(checks).toContainText("Free disk space");
    await expect(checks).toContainText(
      "The machine is low on disk space. Free some space, then check again.",
    );
    await expect(checks).toContainText("free space 2% (limit 10%)");
    await expect(checks).toContainText("Model access");
    await expect(checks).toContainText(
      "The coding agent cannot reach its model with its current sign-in. Sign in again.",
    );
    await expect(checks).toContainText("claude: not signed in");
    // An id nobody named is shown as it is, with no advice made up.
    await expect(checks).toContainText("mystery_check");
    await expect(checks).toContainText("No reason supplied.");
    await shot(page, "machine-page-checks");
  });

  test("a failed capability check stops only the work that needs it", async ({ page }) => {
    await open(
      page,
      fixture(
        {
          readiness: "needs_attention",
          readinessReason: "check_failed",
          failedCheckIds: ["capability:git"],
        },
        {
          allBlocked: false,
          blockedCapabilities: ["git"],
          failedChecks: [{
            checkId: "capability:git",
            reason: "git not found",
          }],
        },
      ),
    );
    await expect(banner(page)).toContainText("1 check failed.");
    await expect(banner(page)).toContainText(
      "Work that needs git access is paused. Other work continues.",
    );
    await shot(page, "machine-page-capability-only");
    await openChecks(page);
    await expect(page.getByTestId("machine-checks")).toContainText(
      "The coding agent cannot make a working copy of a repository.",
    );
  });
});

test.describe("machine page: every check and who retired it", () => {
  const observed = "2026-11-27T15:30:00.000Z";
  const check = (
    checkId: string,
    result: "pass" | "fail" | "unknown" | "not_applicable",
    reason: string | null = null,
    componentKey: string | null = null,
  ) => ({ checkId, componentKey, result, reason, observedAt: observed });

  test("each check has its result, when it ran and what to do", async ({ page }) => {
    await open(
      page,
      fixture({
        readiness: "needs_attention",
        readinessReason: "check_failed",
        failedCheckIds: ["disk_threshold"],
      }, {
        allBlocked: true,
        failedChecks: [{ checkId: "disk_threshold", reason: "2% free" }],
        checks: [
          check("disk_threshold", "fail", "2% free"),
          check("supervisor_health", "pass"),
          check("capability:git", "unknown"),
          check("capability:model", "pass", null, "harness.claude"),
          check("capability:reviewer", "not_applicable"),
        ],
      }),
    );
    await openChecks(page);
    const checks = page.getByTestId("machine-checks");
    for (
      const word of [
        "Passed",
        "Failed",
        "Could not be checked",
        "Does not apply",
        "Model access (Claude Code)",
        "Bakery could not run this check. Check again in a moment.",
        "The machine is low on disk space.",
        "2% free",
      ]
    ) await expect(checks).toContainText(word);
    await expect(checks).toContainText("Nov 27, 2026");
    await expect(checks).not.toContainText("No failed checks reported.");
    await expect(checks).not.toContainText(
      "The worker is not running properly.",
    );
    if (test.info().project.name === "desktop") {
      for (const column of ["Check", "Result", "Checked", "What to do"]) {
        await expect(
          checks.getByRole("columnheader", { name: column, exact: true })
            .first(),
        ).toBeVisible();
      }
    }
    await shot(page, "machine-page-checks-table");
  });

  test("checks that all pass say there are no failures", async ({ page }) => {
    await open(
      page,
      fixture({}, { checks: [check("disk_threshold", "pass")] }),
    );
    await openChecks(page);
    const checks = page.getByTestId("machine-checks");
    await expect(checks).toContainText("No failed checks reported.");
    await expect(checks).toContainText("Free disk space");
    await expect(checks).toContainText("Passed");
  });

  test("an offline machine's old results are out of date, not unrunnable", async ({ page }) => {
    await open(
      page,
      fixture({ connectivity: "offline" }, {
        checks: [
          check("disk_threshold", "unknown"),
          check("capability:git", "unknown"),
        ],
      }),
    );
    await openChecks(page);
    const checks = page.getByTestId("machine-checks");
    await expect(checks.getByText("Out of date", { exact: true }))
      .toHaveCount(2);
    await expect(checks).toContainText(
      "This result is out of date. It is checked again when the machine is back.",
    );
    await expect(checks).not.toContainText("Bakery could not run this check");
    await expect(checks).not.toContainText("No failed checks reported.");
    await shot(page, "machine-page-checks-out-of-date");
  });

  test("the banner and the tab count failed checks apart from ones that did not run", async ({ page }) => {
    await open(
      page,
      fixture({
        readiness: "needs_attention",
        readinessReason: "check_failed",
        failedCheckIds: ["disk_threshold", "supervisor_health"],
      }, {
        allBlocked: true,
        failedChecks: [
          { checkId: "disk_threshold", reason: "2% free" },
          { checkId: "supervisor_health", reason: null },
        ],
        checks: [
          check("disk_threshold", "fail", "2% free"),
          check("supervisor_health", "unknown"),
        ],
      }),
    );
    await expect(banner(page)).toContainText(
      "1 check failed and 1 could not be run.",
    );
    await expect(sectionEntry(page, "Checks and software"))
      .toContainText("1 failed");
    await openChecks(page);
    const checks = page.getByTestId("machine-checks");
    await expect(checks.getByText("Failed", { exact: true })).toHaveCount(1);
    await expect(checks.getByText("Could not be checked", { exact: true }))
      .toHaveCount(1);
    await shot(page, "machine-page-checks-mixed-count");
  });

  for (
    const [name, line] of [
      ["Riley Chen", "Retired by Riley Chen on Nov 27, 2026"],
      [null, "Retired on Nov 27, 2026"],
    ] as const
  ) {
    test(`a retired machine says ${line.slice(0, 10)}${name ? " who" : " when only"}`, async ({ page }) => {
      await open(
        page,
        fixture({ status: "revoked", desiredMode: "revoked" }, {
          retirement: { principalId: null, name, at: observed },
        }),
      );
      await expect(page.getByTestId("machine-detail-page")).toContainText(line);
      if (name) await shot(page, "machine-page-retired-by");
    });
  }
});

test.describe("machine page: mode and Retire", () => {
  test("an administrator changes the mode, and Resume resumes it", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    const mode = page.getByTestId("machine-mode");
    await expect(mode.getByRole("radio", { name: "Taking work" }))
      .toBeChecked();
    // The control shows the server's state, so it changes when the update returns.
    await mode.getByRole("radio", { name: "Paused" }).click({ force: true });
    await expect(banner(page)).toContainText("It keeps the work it has.");
    await expect(page.getByTestId("machine-mode-note")).toHaveCount(0);
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.postDataJSON()).toEqual({ status: "offline" });
    expect(f.patches[0]!.headers()["if-match"]).toBe('"v1"');
    expect(f.patches[0]!.headers()["idempotency-key"]).toBeTruthy();
    await expect(banner(page)).toContainText(
      "It takes no new work until someone resumes it.",
    );
    await shot(page, "machine-page-mode");
    await banner(page).getByRole("button", { name: "Resume" }).click();
    await expect(banner(page)).toHaveCount(0);
    expect(f.patches).toHaveLength(2);
    expect(f.patches[1]!.postDataJSON()).toEqual({ status: "online" });
    await expect(page.getByTestId("machine-mode-note")).toHaveText(
      "Taking work again.",
    );
    await expect(mode.getByRole("radio", { name: "Taking work" }))
      .toBeChecked();
  });

  test("someone else changed it first: the page says so and shows the latest state", async ({ page }) => {
    const f = fixture();
    f.refuseWith = 412;
    await open(page, f);
    const mode = page.getByTestId("machine-mode");
    await mode.getByRole("radio", { name: "Drain" }).click({
      force: true,
    });
    await expect(page.getByTestId("machine-mode-note")).toHaveText(
      "Someone else changed this machine. The latest state is shown.",
    );
    await expect(mode.getByRole("radio", { name: "Taking work" }))
      .toBeChecked();
  });

  test("Retire asks first, then retires; a retired machine has no mode control", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await page.getByRole("button", { name: "Retire this machine" }).first()
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Retire fixture-host?");
    await expect(dialog).toContainText(
      "It stops taking new work now and its sign-in to Bakery ends.",
    );
    await expect(dialog).toContainText(
      "The machine can be set up again later.",
    );
    // The one thing a person fears: what happens to what is running on it.
    await expect(dialog).toContainText(
      'If it is running tasks, retiring now cuts them off. Bakery marks each one "Lost contact" when its time runs out.',
    );
    await expect(dialog).toContainText(
      "To let them finish first, choose Drain.",
    );
    await expect(dialog.getByRole("button")).toHaveText([
      "Cancel",
      "Drain instead",
      "Retire now",
    ]);
    await shot(page, "machine-page-retire", [], { windowOnly: true });
    // Cancelling retires nothing.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(f.revokes).toHaveLength(0);
    await page.getByRole("button", { name: "Retire this machine" }).first()
      .click();
    await page.getByRole("alertdialog").getByRole("button", {
      name: "Retire now",
    }).click();
    await expect(setUpAgain(page)).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    expect(f.revokes).toHaveLength(1);
    expect(f.revokes[0]!.headers()["idempotency-key"]).toBeTruthy();
    await expect(page.getByTestId("machine-mode")).toHaveCount(0);
    await expect(page.getByTestId("machine-retire")).toHaveCount(0);
  });

  test("Drain instead sets the mode, closes the dialog and retires nothing", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await page.getByRole("button", { name: "Retire this machine" }).first()
      .click();
    await page.getByRole("alertdialog").getByRole("button", {
      name: "Drain instead",
    }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(banner(page)).toContainText(
      "It takes no new work and stops once its current work is done.",
    );
    await expect(banner(page)).toBeInViewport();
    await expect(banner(page)).toBeFocused();
    await expect(page.getByTestId("machine-mode-note")).toHaveCount(0);
    expect(f.patches).toHaveLength(1);
    expect(f.patches[0]!.postDataJSON()).toEqual({ status: "draining" });
    expect(f.revokes).toHaveLength(0);
    await shot(page, "machine-page-finish-instead", [], { windowOnly: true });
  });

  test("a retired machine has one action, Set up again, which re-pairs the same machine in the wizard's words", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" });
    await page.clock.install();
    await open(page, f);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Repair|enrollment/i }))
      .toHaveCount(0);
    await setUpAgain(page).click();
    expect(f.repairs).toHaveLength(1);
    expect(f.repairs[0]!.headers()["idempotency-key"]).toBeTruthy();
    const setup = page.getByTestId("machine-repair");
    await expect(
      setup.getByRole("heading", { name: "Set up fixture-host again" }),
    )
      .toBeVisible();
    await expect(
      setup.locator("[data-slot=code-block], [data-ui-component=codeBlock]"),
    ).toContainText(
      "link --server http://127.0.0.1 --code REPA-IR01",
    );
    await expect(setup).toContainText("Paste it in a terminal on the machine.");
    await expect(setup).toContainText("Works once, for 10 minutes");
    await expect(setup).toContainText(
      "gets version 0.1.0-rc.1, the newest published release",
    );
    await expect(setup.getByTestId("machine-add-status")).toHaveText(
      "Waiting for the machine · this page updates by itself",
    );
    await expect(setup.getByText(REPAIR_CODE)).toHaveCount(0);
    await expect(setUpAgain(page)).toHaveCount(0);
    await expect(page.getByText(/setup key|worker host|Run the worker/i))
      .toHaveCount(0);
    const headingBox = await page.getByTestId("machine-detail-page")
      .getByRole("heading", { level: 1 }).boundingBox();
    const setupBox = await setup.boundingBox();
    expect(headingBox!.y).toBeLessThan(setupBox!.y);
    await shot(page, "machine-page-set-up-again");
    await page.clock.fastForward(2 * 60_000 + 1_000);
    await expect(setup.getByTestId("machine-add-status")).toHaveText(
      "Still waiting. If the terminal shows an error, it says what to do.",
    );
    await setup.getByRole("button", { name: "Set up by hand instead" }).click();
    await expect(setup.getByText(REPAIR_CODE)).toBeVisible();
    await expect(
      setup.locator("[data-slot=code-block], [data-ui-component=codeBlock]")
        .first(),
    )
      .not.toContainText("link --server");
    await expect(setup).toContainText("BAKERY_WORKER_NAME=fixture-host");
    await expect(setup).toContainText(
      "BAKERY_WORKER_AGENT_WORKSPACE=/workspace/repository",
    );
    await expect(setup).not.toContainText("_HARNESS");
    await expect(setup.getByText("Waiting for the machine to connect…"))
      .toHaveCount(0);
    await expect(setup.getByText("is not a supported system yet"))
      .toHaveCount(0);
    expect(f.repairs).toHaveLength(1);
    await shot(page, "machine-page-set-up-by-hand");
    f.repairState = "consumed";
    await expect(async () => {
      await page.clock.fastForward(30_000);
      await expect(page.getByTestId("machine-repair")).toHaveCount(0, {
        timeout: 2_000,
      });
    }).toPass();
  });

  test("Set up again with a code still pending replaces it with a new command", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      pendingRepair: true,
    });
    await open(page, f);
    await setUpAgain(page).click();
    await expect(
      page.getByTestId("machine-repair").locator(
        "[data-slot=code-block], [data-ui-component=codeBlock]",
      ),
    ).toBeVisible();
    expect(f.cancels).toBe(1);
    expect(f.repairs).toHaveLength(2);
    await expect(page.getByText("Bakery could not start the setup."))
      .toHaveCount(0);
  });

  test("a command that expired unused is taken away and offers a new one", async ({ page, context }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" });
    await page.clock.install();
    await open(page, f);
    await setUpAgain(page).click();
    const setup = page.getByTestId("machine-repair");
    await expect(
      setup.locator("[data-slot=code-block], [data-ui-component=codeBlock]"),
    ).toBeVisible();
    f.repairState = "expired";
    await expect(async () => {
      await page.clock.fastForward(30_000);
      await expect(setup).toContainText(
        "This command expired before it was used.",
        { timeout: 2_000 },
      );
    }).toPass();
    await expect(
      setup.locator("[data-slot=code-block], [data-ui-component=codeBlock]"),
    ).toHaveCount(0);
    await shot(page, "machine-page-set-up-expired");
    f.repairState = "pending";
    await context.setOffline(true);
    await expect(setup.getByRole("button", { name: "Get a new command" }))
      .toBeDisabled();
    await context.setOffline(false);
    await setup.getByRole("button", { name: "Get a new command" }).click();
    await expect.poll(() => f.repairs.length).toBe(2);
  });

  test("a machine with a banner keeps its status word in the header", async ({ page }) => {
    await open(page, fixture({ status: "offline", connectivity: "offline" }));
    await expect(banner(page)).toBeVisible();
    const badge = page.getByTestId("machine-detail-page").locator(
      '[data-ui-component="badge"]',
    );
    await expect(badge.filter({ hasText: /^Offline$/ })).toHaveCount(1);
  });

  for (
    const [name, facts, words] of [
      [
        "finishing with work",
        {
          desiredMode: "draining",
          status: "draining",
          unsettledAttemptCount: 2,
        },
        "It finishes 2 tasks, then takes nothing new.",
      ],
      [
        "finished",
        {
          desiredMode: "draining",
          status: "draining",
          unsettledAttemptCount: 0,
        },
        "It has no work left. You can retire it.",
      ],
      [
        "paused with work",
        { desiredMode: "paused", status: "offline", unsettledAttemptCount: 1 },
        "1 task continues.",
      ],
    ] as const
  ) {
    test(`a machine ${name} counts its tasks in the banner`, async ({ page }) => {
      await open(page, fixture(facts));
      await expect(banner(page)).toContainText(words);
      await shot(page, `machine-page-${name.replaceAll(" ", "-")}`);
    });
  }

  test("Drain sets the draining mode", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await page.getByTestId("machine-mode").getByRole("radio", { name: "Drain" })
      .click();
    await expect.poll(() => f.patches.length).toBe(1);
    expect(f.patches[0]!.postDataJSON()).toEqual({ status: "draining" });
  });

  test("a draining machine shows Draining with its tasks left and a Resume button", async ({ page }) => {
    await open(
      page,
      fixture({
        desiredMode: "draining",
        status: "draining",
        unsettledAttemptCount: 2,
      }),
    );
    const badge = page.getByTestId("machine-detail-page").locator(
      '[data-ui-component="badge"]',
    );
    await expect(badge.filter({ hasText: "Draining · 2 tasks left" }))
      .toHaveCount(1);
    await expect(banner(page)).toContainText("It finishes 2 tasks");
    await expect(page.locator('[data-ui-region="machine-readouts"]'))
      .toContainText("2 of 2");
    await expect(banner(page).getByRole("button", { name: "Resume" }))
      .toBeVisible();
    await shot(page, "detail-draining");
  });

  for (
    const [left, text] of [
      [2, "Draining · 2 tasks left"],
      [1, "Draining · 1 task left"],
      [0, "Drained"],
    ] as const
  ) {
    test(`a draining machine with ${left} tasks left reads "${text}" on the page and in the list`, async ({ page }) => {
      const f = fixture({
        desiredMode: "draining",
        status: "draining",
        unsettledAttemptCount: left,
      });
      await open(page, f);
      await page.route(
        (url) => url.pathname === "/v1/workers",
        (route) =>
          route.fulfill(json({ items: [worker(f)], nextCursor: null })),
      );
      await expect(
        page.getByTestId("machine-detail-page").locator(
          '[data-ui-component="badge"]',
        ).filter({ hasText: text }),
      ).toHaveCount(1);
      await page.goto("/machines");
      await expect(page.locator('[data-slot="machine-row-summary"]'))
        .toContainText(text);
      if (left === 2) await shot(page, "list-draining");
    });
  }

  test("Resume asks for the accepting mode", async ({ page }) => {
    const f = fixture({ desiredMode: "draining", status: "draining" });
    await open(page, f);
    await banner(page).getByRole("button", { name: "Resume" }).click();
    await expect.poll(() => f.patches.length).toBe(1);
    expect(f.patches[0]!.postDataJSON()).toEqual({ status: "online" });
  });

  for (const unsettled of [0, 2]) {
    test(`retiring a finishing machine with ${unsettled} tasks does not offer to finish`, async ({ page }) => {
      await open(
        page,
        fixture({
          desiredMode: "draining",
          status: "draining",
          unsettledAttemptCount: unsettled,
        }),
      );
      await page.getByRole("button", { name: "Retire this machine" }).first()
        .click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Retire fixture-host?");
      await expect(dialog).not.toContainText("choose Drain");
      await expect(dialog.getByRole("button")).toHaveText([
        "Cancel",
        "Retire now",
      ]);
      await shot(page, `machine-page-retire-finishing-${unsettled}`, [], {
        windowOnly: true,
      });
    });
  }

  test("a busy machine behind the server says it is waiting to update and names the runs", async ({ page }) => {
    await open(
      page,
      fixture({ unsettledAttemptCount: 2 }, {
        workerBuild: {
          workerVersion: "1.0.0",
          serverWorkerVersion: "1.1.0",
          workerUpdate: {
            state: "waiting_for_idle",
            targetVersion: "1.1.0",
            detail: null,
            reason: null,
            reportedAt: "2026-01-01T00:00:00.000Z",
          },
          waitingRunNames: ["Fix login", "Add export"],
        },
      }),
    );
    await expect(page.getByTestId("machine-about")).toContainText(
      "Waiting to update: Fix login, Add export",
    );
  });

  test("retiring a machine with unfinished tasks says they are cut off", async ({ page }) => {
    await open(page, fixture({ unsettledAttemptCount: 2 }));
    await page.getByRole("button", { name: "Retire this machine" }).first()
      .click();
    await expect(page.getByRole("alertdialog")).toContainText(
      'It is running 2 tasks. Retiring now cuts them off, and Bakery marks each one "Lost contact" when its time runs out.',
    );
    await shot(page, "machine-page-retire-running", [], { windowOnly: true });
  });

  test("a retired machine shows its header and About, with no banner and no empty Checks or Coding agents", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      system: { os: "macos", architecture: "arm64" },
    });
    await open(page, f);
    const detail = page.getByTestId("machine-detail-page");
    await expect(banner(page)).toHaveCount(0);
    await expect(
      detail.locator('[data-ui-component="badge"]').filter({
        hasText: /^Retired$/,
      }),
    ).toHaveCount(1);
    await expect(page.getByTestId("machine-about")).toBeVisible();
    await expect(page.getByTestId("machine-checks")).toHaveCount(0);
    await expect(page.getByTestId("machine-agents")).toHaveCount(0);
    await expect(detail.getByText("No failed checks reported.")).toHaveCount(0);
    await expect(detail.getByText("No software has been reported."))
      .toHaveCount(0);
  });

  test("a retired Linux machine on an unlisted processor shows the warning as a plain line under the heading", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      system: { os: "linux", architecture: "riscv64" },
    });
    await page.clock.install();
    await open(page, f);
    await setUpAgain(page).click();
    const setup = page.getByTestId("machine-repair");
    const warning = setup.getByText(
      "Linux riscv64 is not a supported system yet. These are the same steps this machine was set up with.",
    );
    await expect(warning).toBeVisible();
    // A line of text, not a second banner.
    await expect(
      setup.locator('[data-ui-component="alertBanner"]').filter({
        hasText: "is not a supported system yet",
      }),
    ).toHaveCount(0);
  });

  test("a retired machine on a supported system sets up again with no warning", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      system: { os: "linux", architecture: "arm64" },
    });
    await page.clock.install();
    await open(page, f);
    await setUpAgain(page).click();
    const setup = page.getByTestId("machine-repair");
    await expect(
      setup.locator("[data-slot=code-block], [data-ui-component=codeBlock]"),
    ).toContainText(
      "link --server",
    );
    await expect(setup.getByText("is not a supported system yet"))
      .toHaveCount(0);
  });

  test("a retired Linux machine on any processor keeps its steps, with a warning", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      system: { os: "linux", architecture: "riscv64" },
    });
    await page.clock.install();
    await open(page, f);
    await setUpAgain(page).click();
    const setup = page.getByTestId("machine-repair");
    await expect(setup.getByText(REPAIR_CODE)).toBeVisible();
    await expect(setup).toContainText("BAKERY_WORKER_NAME=fixture-host");
    await expect(
      setup.getByText(
        "Linux riscv64 is not a supported system yet. These are the same steps this machine was set up with.",
      ),
    ).toBeVisible();
  });

  test("a retired Mac is told it cannot be set up again, with no button and no setup made", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      system: { os: "macos", architecture: "arm64" },
    });
    await open(page, f);
    await expect(page.getByTestId("machine-detail-page")).toContainText(
      "Bakery has no installer for this system yet, so this machine cannot be set up again.",
    );
    await expect(banner(page)).toHaveCount(0);
    await expect(setUpAgain(page)).toHaveCount(0);
    await expect(page.getByTestId("machine-repair")).toHaveCount(0);
    expect(f.repairs).toHaveLength(0);
    await shot(page, "machine-page-retired-mac");
  });

  test("Retire on a Mac says it cannot be set up again", async ({ page }) => {
    const f = fixture({}, { system: { os: "macos", architecture: "arm64" } });
    await open(page, f);
    await page.getByRole("button", { name: "Retire this machine" }).first()
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "Bakery has no installer for this system yet, so it cannot be set up again.",
    );
    await expect(dialog.getByText("The machine can be set up again later."))
      .toHaveCount(0);
    // The viewport, not the page: the dialog is an overlay on the window.
    await shot(page, "machine-page-retire-mac", [], { windowOnly: true });
  });

  test("anyone but an administrator sees the page without the controls", async ({ page }) => {
    await open(
      page,
      fixture({ status: "offline", desiredMode: "paused" }),
      "developer",
    );
    await expect(banner(page)).toContainText(
      "It takes no new work until someone resumes it.",
    );
    // The fix changes the machine, so it is for administrators.
    await expect(banner(page).getByRole("button")).toHaveCount(0);
    await expect(page.getByTestId("machine-mode")).toHaveCount(0);
    await expect(page.getByTestId("machine-retire")).toHaveCount(0);
  });
});

test.describe("machine page: software changes", () => {
  const UPDATABLE = [
    softwareComponent(
      "worker-supervisor",
      "worker",
      "3.0.0",
      "bakery",
      "3.1.0",
    ),
    softwareComponent(
      "harness.claude",
      "harness",
      "1.2.0",
      "external",
      "1.3.0",
    ),
  ];
  const update = (page: Page) =>
    page.getByTestId("machine-software").getByRole("button", {
      name: "Update worker-supervisor to 3.1.0",
    });
  const card = (page: Page) => page.getByTestId("machine-software-operation");

  test("an administrator updates what Bakery installed after a confirm that says the machine waits", async ({ page }) => {
    const f = fixture({}, { components: UPDATABLE });
    await open(page, f);
    await openChecks(page);
    const software = page.getByTestId("machine-software");
    await expect(software.getByRole("button", { name: /^Update / }))
      .toHaveCount(
        1,
      );
    await expect(software).toContainText("Updated on the machine");
    await expect(card(page)).toHaveCount(0);
    await update(page).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Update worker-supervisor to 3.1.0?");
    await expect(dialog).toContainText(
      "If fixture-host is running work, Bakery waits until it finishes. No new work starts on fixture-host until this is done.",
    );
    await shot(page, "machine-page-software-confirm", [], { windowOnly: true });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(f.changes).toHaveLength(0);
    await update(page).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Update" })
      .click();
    await expect(card(page)).toContainText(
      "Updating worker-supervisor to 3.1.0",
    );
    expect(f.changes).toHaveLength(1);
    expect(f.changes[0]!.postDataJSON()).toEqual({
      verb: "update_component",
      componentKey: "worker-supervisor",
      targetVersion: "3.1.0",
    });
    expect(f.changes[0]!.headers()["idempotency-key"]).toBeTruthy();
    await shot(page, "machine-page-software-updating");
  });

  test("the header says Updating while a change is open and stops when it ends", async ({ page }) => {
    const f = fixture({}, {
      capabilities: ["git", "shell"],
      operations: [operation({ phase: "waiting_for_idle" })],
    });
    await open(page, f);
    const badge = page.getByTestId("machine-detail-page").locator(
      '[data-ui-component="badge"]',
    );
    await expect(badge.filter({ hasText: /^Updating$/ })).toHaveCount(1);
    f.operations = [operation({ phase: "succeeded" })];
    await page.reload();
    await expect(badge.filter({ hasText: /^Updating$/ })).toHaveCount(0);
  });

  for (
    const aligned of [
      {
        row: "worker-supervisor",
        name: "worker-supervisor",
        status: "3.1.0 is available",
      },
      {
        row: "Claude Code",
        name: "Claude Code",
        status: "Updated on the machine",
      },
    ]
  ) {
    test(
      "on desktop the Update cell of " + aligned.row +
        " starts at the same height as the other cells of its row",
      async ({ page }) => {
        test.skip(test.info().project.name !== "desktop");
        const f = fixture({}, { components: UPDATABLE });
        await open(page, f);
        await openChecks(page);
        const row = page.getByTestId("machine-software").getByRole("row")
          .filter({
            hasText: aligned.row,
          });
        const textTop = (text: string) =>
          row.evaluate((element, wanted) => {
            const walker = element.ownerDocument.createTreeWalker(element, 4);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (node.textContent?.trim() === wanted) {
                const range = element.ownerDocument.createRange();
                range.selectNodeContents(node);
                return range.getBoundingClientRect().top;
              }
            }
            return null;
          }, text);
        const name = await textTop(aligned.name);
        const status = await textTop(aligned.status);
        expect(name).not.toBeNull();
        expect(status).not.toBeNull();
        expect(Math.abs(status! - name!)).toBeLessThanOrEqual(0.5);
      },
    );
  }
  test("a retired machine lists what is available but offers no Update", async ({ page }) => {
    const f = fixture({ status: "revoked", desiredMode: "revoked" }, {
      components: UPDATABLE,
    });
    await open(page, f);
    await openChecks(page);
    const software = page.getByTestId("machine-software");
    await expect(software).toContainText("3.1.0 is available");
    await expect(software.getByRole("button", { name: /^Update / }))
      .toHaveCount(0);
  });

  const withoutUpdatingBadge: [
    string,
    Partial<Facts>,
    Partial<Fixture>,
    string,
  ][] = [
    ["offline", { connectivity: "offline" }, {}, "Offline"],
    [
      "needing attention",
      {
        readiness: "needs_attention",
        readinessReason: "check_failed",
        failedCheckIds: ["capability:git"],
      },
      {
        blockedCapabilities: ["git"],
        failedChecks: [{ checkId: "capability:git", reason: "git missing" }],
      },
      "Needs attention",
    ],
  ];
  for (const [name, facts, extra, badge] of withoutUpdatingBadge) {
    test(`a machine ${name} keeps its own header badge while a change is open`, async ({ page }) => {
      const f = fixture(facts, {
        ...extra,
        capabilities: ["git", "shell"],
        operations: [operation({ phase: "waiting_for_idle" })],
      });
      await open(page, f);
      const badges = page.getByTestId("machine-detail-page").locator(
        '[data-ui-component="badge"]',
      );
      await expect(badges.filter({ hasText: new RegExp(`^${badge}$`) }))
        .toHaveCount(1);
      await expect(badges.filter({ hasText: /^Updating$/ })).toHaveCount(0);
    });
  }

  test("a member sees the table and the card but no buttons", async ({ page }) => {
    const f = fixture({}, {
      components: UPDATABLE,
      operations: [operation({ phase: "waiting_for_idle" })],
    });
    await open(page, f, "developer");
    await openChecks(page);
    await expect(card(page)).toContainText(
      "Waiting for running work to finish",
    );
    await expect(card(page).getByRole("button")).toHaveCount(0);
    await expect(
      page.getByTestId("machine-software").getByRole("button", {
        name: /^Update /,
      }),
    ).toHaveCount(0);
  });

  for (
    const [name, fields, title, body, buttons] of [
      [
        "waiting for running work to finish",
        { phase: "waiting_for_idle" },
        "Waiting for running work to finish",
        "Bakery updates worker-supervisor when fixture-host is idle. Nothing is stopped.",
        ["Cancel"],
      ],
      [
        "a wait that ran out",
        { phase: "needs_attention", result: { reason: "idle_wait_exceeded" } },
        "Still waiting after 30 minutes",
        "fixture-host has been busy since",
        ["Cancel"],
      ],
      [
        "an outcome the machine has not reported",
        { phase: "reconciling" },
        "Bakery can't tell whether worker-supervisor was updated",
        "It reads the machine again when it next reports. Nothing else changes until then.",
        [],
      ],
      [
        "a change that was put back",
        { phase: "failed", result: { reason: "rolled_back" } },
        "worker-supervisor was not updated",
        "The new version did not work, so Bakery put the old one back. worker-supervisor still runs 3.0.0.",
        ["Try again"],
      ],
      [
        "a finished change",
        { phase: "succeeded" },
        "worker-supervisor is now 3.1.0",
        null,
        [],
      ],
      [
        "a change canceled because the machine was retired",
        { phase: "canceled", result: { reason: "host_revoked" } },
        "Update canceled",
        "fixture-host was retired, so Bakery canceled it.",
        [],
      ],
      [
        "a change the machine never came back for",
        { phase: "expired" },
        "Update did not start",
        "fixture-host did not come back within a day, so Bakery dropped it.",
        ["Try again"],
      ],
    ] as const
  ) {
    test(`the card for ${name} says what is happening and offers only what works`, async ({ page }) => {
      const f = fixture({}, {
        components: UPDATABLE,
        operations: [operation(fields)],
      });
      await open(page, f);
      await openChecks(page);
      await expect(card(page)).toContainText(title);
      if (body !== null) await expect(card(page)).toContainText(body);
      await expect(card(page).getByRole("button")).toHaveText([...buttons]);
    });
  }

  test("Cancel stops a change that has not started and says so", async ({ page }) => {
    const f = fixture({}, {
      components: UPDATABLE,
      operations: [operation({ phase: "waiting_for_idle" })],
    });
    await open(page, f);
    await openChecks(page);
    await shot(page, "machine-page-software-waiting");
    await card(page).getByRole("button", { name: "Cancel" }).click();
    await expect(card(page)).toContainText("Update canceled");
    expect(f.operationCancels).toHaveLength(1);
    expect(new URL(f.operationCancels[0]!.url()).pathname).toBe(
      `/v1/workers/${MACHINE_ID}/maintenance/${OPERATION_ID}/cancellations`,
    );
    expect(f.operationCancels[0]!.headers()["idempotency-key"]).toBeTruthy();
  });

  test("Try again after a failure asks again for the same version", async ({ page }) => {
    const f = fixture({}, {
      components: UPDATABLE,
      operations: [
        operation({ phase: "failed", result: { reason: "rolled_back" } }),
      ],
    });
    await open(page, f);
    await openChecks(page);
    await shot(page, "machine-page-software-failed");
    await card(page).getByRole("button", { name: "Try again" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Update worker-supervisor to 3.1.0?");
    await dialog.getByRole("button", { name: "Update" }).click();
    await expect(card(page)).toContainText(
      "Updating worker-supervisor to 3.1.0",
    );
    expect(f.changes).toHaveLength(1);
  });

  test("while a change is open, pressing Update says so and asks nothing", async ({ page }) => {
    const f = fixture({}, {
      components: UPDATABLE,
      operations: [operation({ phase: "waiting_for_idle" })],
    });
    await open(page, f);
    await openChecks(page);
    await update(page).click();
    await expect(
      page.getByRole("alert").filter({
        hasText:
          "Bakery is already changing this machine. Wait for it to finish.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(f.changes).toHaveLength(0);
  });

  test("a request the server refuses because another change is open says so", async ({ page }) => {
    const f = fixture({}, { components: UPDATABLE, changeRefusal: 409 });
    await open(page, f);
    await openChecks(page);
    await update(page).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Update" })
      .click();
    await expect(
      page.getByRole("alert").filter({
        hasText:
          "Bakery is already changing this machine. Wait for it to finish.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(f.changes).toHaveLength(1);
  });

  test("a failed read of updates says so, keeps Update enabled and refuses it with the reason", async ({ page }) => {
    const f = fixture({}, {
      components: UPDATABLE,
      maintenanceReadFails: true,
    });
    await open(page, f);
    await openChecks(page);
    const software = page.getByTestId("machine-software");
    const notice =
      "Bakery couldn't check whether this machine is being updated. Try again before you update anything.";
    await expect(software.getByText(notice)).toBeVisible();
    await expect(update(page)).toBeEnabled();
    await shot(page, "machine-page-software-read-failed");
    await update(page).click();
    await expect(
      page.getByRole("alert").filter({
        hasText:
          "Bakery couldn't check for updates in progress. Press Try again above first.",
      }),
    ).toBeVisible();
    await shot(page, "machine-page-software-read-failed-pressed");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(f.changes).toHaveLength(0);
    f.maintenanceReadFails = false;
    await software.getByRole("button", { name: "Try again" }).click();
    await expect(software.getByText(notice)).toHaveCount(0);
    await expect(
      page.getByRole("alert").filter({
        hasText: "Press Try again above first.",
      }),
    ).toHaveCount(0);
    await update(page).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
  });

  test("the list of updates is read again only while an update is open", async ({ page }) => {
    await page.clock.install();
    const f = fixture({}, { components: UPDATABLE });
    await open(page, f);
    await openChecks(page);
    await expect(update(page)).toBeVisible();
    const readsAtRest = f.maintenanceReads;
    await page.clock.runFor(16_000);
    expect(f.maintenanceReads).toBe(readsAtRest);
    await update(page).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Update" })
      .click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(f.changes).toHaveLength(1);
    const readsWhileOpen = f.maintenanceReads;
    await page.clock.runFor(6_000);
    await expect.poll(() => f.maintenanceReads).toBeGreaterThan(
      readsWhileOpen,
    );
  });

  test("an offline machine is told the update starts when it is back", async ({ page }) => {
    const f = fixture({ status: "offline", connectivity: "offline" }, {
      components: UPDATABLE,
    });
    await open(page, f);
    await openChecks(page);
    await update(page).click();
    await expect(page.getByRole("alertdialog")).toContainText(
      "fixture-host is offline, so this starts when it is back.",
    );
  });
});
