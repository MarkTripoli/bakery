import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Request, test } from "@playwright/test";
import { laneBudgetMs } from "./helpers/lane-budget.ts";
import { shot } from "./helpers/real-api.ts";
import { still } from "./helpers/stills.ts";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";

const ENROLLMENT_ID = "00000000-0000-4000-8000-0000000000e1";
const SECOND_ENROLLMENT_ID = "00000000-0000-4000-8000-0000000000e2";
const MACHINE_ID = "00000000-0000-4000-8000-0000000000a1";
const SETUP_CODE = "fixture-setup-code-0001";
const NEW_SETUP_CODE = "fixture-setup-code-0002";
/** The one-use link code and the one-line command the server now returns with a setup. */
const LINK_CODE = "ABCD-2345";
const NEW_LINK_CODE = "WXYZ-6789";
const linkCommand = (code: string) =>
  `npx -y http://127.0.0.1/v1/worker/link.tgz link --server http://127.0.0.1 --code ${code}`;
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

type Setup = {
  /** What a read of the enrollment says. */
  state: "pending" | "consumed" | "canceled" | "expired";
  workerHostId: string | null;
  /** Requests the page made, to look at afterwards. */
  creates: Request[];
  replacements: Request[];
  /** The first `failures` creates are refused. */
  failures: number;
  /** Rows the enrollments list returns. */
  list: unknown[];
};

function newSetup(overrides: Partial<Setup> = {}): Setup {
  return {
    state: "pending",
    workerHostId: null,
    creates: [],
    replacements: [],
    failures: 0,
    list: [],
    ...overrides,
  };
}

const connectedWorker = {
  id: MACHINE_ID,
  principalId: "00000000-0000-4000-8000-0000000000b0",
  name: "build-box-01",
  os: "linux",
  architecture: "arm64",
  capabilities: ["git", "shell", "web", "model", "codex"],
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
  cleanup: { state: "not_requested", requestedAt: null, confirmedAt: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
};

const foundCodex = {
  id: "00000000-0000-4000-8000-0000000000d1",
  componentKey: "harness.codex",
  paymentMethods: ["subscription"],
  kind: "harness",
  actualVersion: "1.0.0",
  actualDigest: null,
  installOwner: "external",
  adapterVersion: "1",
  availableVersion: null,
  channel: null,
  observedAt: "2026-01-01T00:00:00.000Z",
  maintenanceSupport: null,
  agentKey: "codex",
  signIn: "signed_out",
  support: "supported",
  supportedRange: ">=1.0.0",
};

async function open(
  page: Page,
  setup: Setup,
  options: { role?: "admin" | "developer"; path?: string } = {},
) {
  if (test.info().project.name !== "mobile") {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await mockAuthenticatedSession(page);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: options.role ?? "admin",
        capabilities: [],
      })),
  );
  await page.route(
    (url) => url.pathname === "/v1/worker-enrollments",
    (route) => {
      if (route.request().method() === "POST") {
        setup.creates.push(route.request());
        if (setup.failures > 0) {
          setup.failures -= 1;
          return route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "https://bakery.example/problems/x",
              title: "x",
              status: 500,
              code: "INTERNAL",
            }),
          });
        }
        return route.fulfill(json({
          enrollmentId: ENROLLMENT_ID,
          enrollmentToken: SETUP_CODE,
          expiresAt: inMinutes(10),
          linkCode: LINK_CODE,
          workerReleaseState: "published",
          workerRelease: "0.1.0-rc.1",
          command: linkCommand(LINK_CODE),
        }, 201));
      }
      return route.fulfill(json({ items: setup.list, nextCursor: null }));
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/replacements"),
    (route) => {
      setup.replacements.push(route.request());
      return route.fulfill(json({
        enrollmentId: SECOND_ENROLLMENT_ID,
        enrollmentToken: NEW_SETUP_CODE,
        expiresAt: inMinutes(10),
        linkCode: NEW_LINK_CODE,
        workerReleaseState: "published",
        workerRelease: "0.1.0-rc.1",
        command: linkCommand(NEW_LINK_CODE),
      }, 201));
    },
  );
  await page.route(
    (url) => /^\/v1\/worker-enrollments\/[0-9a-f-]{36}$/.test(url.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/").pop();
      return route.fulfill(json({
        enrollmentId: id,
        organizationId: MOCK_ORGANIZATION_ID,
        state: id === SECOND_ENROLLMENT_ID ? "pending" : setup.state,
        expiresAt: inMinutes(10),
        workerHostId: id === SECOND_ENROLLMENT_ID ? null : setup.workerHostId,
        worker: null,
        version: 1,
        snapshotCursor: null,
      }));
    },
  );
  await page.route(
    (url) => /^\/v1\/workers\/[0-9a-f-]{36}$/.test(url.pathname),
    (route) => route.fulfill(json(connectedWorker)),
  );
  await page.route(
    (url) => url.pathname.endsWith("/components"),
    (route) => route.fulfill(json({ items: [foundCodex], nextCursor: null })),
  );
  await page.route(
    (url) => url.pathname.endsWith("/provider-bindings"),
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(
    (url) => url.pathname === "/v1/workers",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.goto(options.path ?? "/machines/new/by-hand");
}

const settingsOf = (page: Page) =>
  page.locator("[data-slot=code-block]").filter({
    hasText: "BAKERY_SERVER_URL=",
  });

const steps = (page: Page) =>
  page.getByRole("list", { name: "Add a machine" }).locator(":scope > li");

const status = (page: Page) => page.getByTestId("machine-add-status");

async function fillAndShow(page: Page, name: string) {
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Show the steps" }).click();
}

test.describe("add a machine by hand", () => {
  test("one form creates one setup and the page waits for the machine to connect", async ({ page, context }) => {
    test.setTimeout(laneBudgetMs(90_000));
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
      .catch(() => undefined);
    const setup = newSetup();
    await open(page, setup);
    await expect(page.getByRole("heading", { name: "Add a machine", level: 1 }))
      .toBeVisible();
    await expect(steps(page)).toHaveCount(6);
    await expect(page.getByRole("radio")).toHaveCount(0);
    await expect(page.getByText("Choose the computer you are adding."))
      .toHaveCount(0);
    for (
      const word of [
        "Capabilities",
        "Dispatch slots",
        "enrollment",
        "worker host",
      ]
    ) {
      await expect(page.getByText(word, { exact: false })).toHaveCount(0);
    }
    await shot(page, "machines-wizard-form");

    await page.getByRole("button", { name: "Show the steps" }).click();
    await expect(page.getByText("Enter a name for this machine."))
      .toBeVisible();
    await expect(page.locator("#machine-add-name")).toBeFocused();
    await page.getByLabel("Name").fill("build-box-01");
    await page.getByLabel("Tasks at once").fill("0");
    await page.getByRole("button", { name: "Show the steps" }).click();
    await expect(page.getByText("Enter a whole number from 1 to 100."))
      .toBeVisible();
    expect(setup.creates).toHaveLength(0);
    await page.getByLabel("Tasks at once").fill("2");
    await shot(page, "machines-wizard-system-error");
    const axeForm = await new AxeBuilder({ page }).analyze();
    expect(axeForm.violations.map((v) => v.id)).toEqual([]);
    await still(page, "byhand-form");
    await page.getByRole("button", { name: "Show the steps" }).click();

    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates).toHaveLength(1);
    expect(setup.creates[0]!.headers()["idempotency-key"]).toBeTruthy();
    expect(setup.creates[0]!.postDataJSON()).toEqual({
      name: "build-box-01",
      capabilities: ["git", "shell", "web", "model", "reviewer"],
      slots: 2,
    });
    await expect(steps(page).first()).toContainText(
      "build-box-01 · 2 tasks at once",
    );
    for (
      const [n, text] of [
        [2, "Save the setup code on the machine"],
        [3, "Add these settings to /etc/bakery/worker.env"],
        [4, "On Ubuntu, give the worker its own copy of Bubblewrap"],
        [5, "Start the Bakery worker"],
        [6, "What Bakery checks"],
      ] as const
    ) {
      await expect(steps(page).nth(n - 1)).toContainText(text);
    }
    const settings = settingsOf(page);
    await expect(settings).toContainText("BAKERY_WORKER_NAME=build-box-01");
    await expect(settings).toContainText("BAKERY_WORKER_SLOTS=2");
    await expect(settings).toContainText(
      "BAKERY_WORKER_CAPABILITIES=git,shell,web,model,reviewer",
    );
    await expect(settings).toContainText(
      "BAKERY_WORKER_AGENT_WORKSPACE=/workspace/repository",
    );
    await expect(settings).not.toContainText(/CLAUDE|CODEX|BAKERY_PI_/);
    await expect(
      page.getByText(
        "Change BAKERY_WORKER_AGENT_WORKSPACE to the folder of the Git repository the coding agents work in on this machine. The folder must already exist and be a git clone of the repository.",
      ),
    ).toBeVisible();
    await expect(settings).not.toContainText(SETUP_CODE);
    expect(page.url()).not.toContain(SETUP_CODE);
    const stored = await page.evaluate(() =>
      JSON.stringify([
        ...Object.entries(localStorage),
        ...Object.entries(sessionStorage),
      ])
    );
    expect(stored).not.toContain(SETUP_CODE);
    await expect(status(page)).toHaveText("Listening for the machine…");
    await expect(page.getByTestId("machine-add-left")).toHaveText(
      "Works for 10 more minutes",
    );
    await expect(
      page.locator("[data-slot=code-block]").filter({
        hasText: "sudo systemctl enable --now bakery-worker",
      }),
    ).toBeVisible();
    await expect(
      page.locator("[data-slot=code-block]").filter({
        hasText: "cat > /var/lib/bakery/worker/enrollment-token",
      }),
    ).toBeVisible();
    const prose = await page.getByTestId("machine-wizard").evaluate((element) =>
      (element as HTMLElement).innerText.replace(/BAKERY_[A-Z0-9_]+/g, "")
    );
    expect(prose).not.toMatch(/harness/i);
    const copies = page.getByRole("button", { name: /^Copy / });
    await expect(copies).toHaveCount(5);
    await copies.first().click();
    await expect(page.getByRole("button", { name: "Copied", exact: true }))
      .toHaveCount(1);
    await expect(copies).toHaveCount(5, { timeout: 4_000 });
    await shot(page, "machines-wizard-install");
    const axeInstall = await new AxeBuilder({ page }).analyze();
    expect(axeInstall.violations.map((v) => v.id)).toEqual([]);
    await still(page, "byhand-install");

    setup.state = "consumed";
    setup.workerHostId = MACHINE_ID;
    await expect(status(page)).toHaveText(
      "Needs attention. Open build-box-01",
      { timeout: 30_000 },
    );
    await expect(
      page.getByText("Codex needs you to sign in before it takes work."),
    ).toBeVisible();
    await shot(page, "machines-wizard-connected-ready");
    await still(page, "byhand-ready");
    await page.getByRole("button", { name: "Sign in to Codex" }).click();
    await expect(page).toHaveURL(new RegExp(`/machines/${MACHINE_ID}`));
    await expect(page.getByTestId("agent-sign-in")).toContainText("Codex");
    await expect(page.getByTestId("agent-sign-in")).toContainText(
      "Who can read this sign-in",
    );
    expect(setup.creates).toHaveLength(1);
  });

  test("the Ubuntu step gives the worker its own Bubblewrap and names Node 24", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup);
    await fillAndShow(page, "ubuntu-box-01");
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    const sandboxStep = steps(page).nth(3);
    await expect(sandboxStep).toContainText(
      "On Ubuntu, give the worker its own copy of Bubblewrap",
    );
    const commands = sandboxStep.locator("[data-slot=code-block]");
    for (
      const line of [
        "sudo install -D -m 0755 /usr/bin/bwrap /usr/lib/bakery-worker/bwrap",
        "sudo tee /etc/apparmor.d/bakery-worker-bwrap > /dev/null <<'EOF'",
        "profile bakery-worker-bwrap /usr/lib/bakery-worker/bwrap flags=(unconfined) {",
        "userns,",
        "sudo apparmor_parser -r -W /etc/apparmor.d/bakery-worker-bwrap",
      ]
    ) {
      await expect(commands).toContainText(line);
    }
    await expect(
      sandboxStep.getByRole("button", { name: "Copy sandbox commands" }),
    ).toBeVisible();
    await expect(sandboxStep).toContainText(
      "Every machine also needs Node 24. The worker uses the file named by BAKERY_NODE, then the node on PATH, then /usr/bin/node.",
    );
    await expect(sandboxStep).toContainText("BAKERY_WORKER_BWRAP");
    await expect(sandboxStep).toContainText("Loading it needs sudo once.");
    await expect(sandboxStep).toContainText(
      "apparmor.service loads /etc/apparmor.d, including on non-Ubuntu hosts",
    );
    await expect(sandboxStep).toContainText(
      "If the worker exits with WORKER_SANDBOX_UNAVAILABLE, run sudo apparmor_parser -r -W /etc/apparmor.d/bakery-worker-bwrap and restart the worker.",
    );
    await expect(steps(page).nth(4)).toContainText("Start the Bakery worker");
    await still(page, "ubuntu-setup-steps", undefined, {
      scrollTo: sandboxStep,
    });
  });

  test("the machine's system is not asked: the setup names no os or processor", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup);
    await fillAndShow(page, "intel-box-01");
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates).toHaveLength(1);
    const sent = setup.creates[0]!.postDataJSON();
    expect(sent.os).toBeUndefined();
    expect(sent.architecture).toBeUndefined();
    await expect(page.getByText("is not a supported system yet")).toHaveCount(
      0,
    );
  });

  test("a macOS setup left from before is not offered instructions that do not exist", async ({ page }) => {
    const setup = newSetup({
      list: [{
        enrollmentId: ENROLLMENT_ID,
        state: "pending",
        name: "old-mac-setup",
        os: "macos",
        architecture: "arm64",
        capabilities: ["git", "shell", "web", "model", "claude"],
        slots: 1,
        expiresAt: inMinutes(5),
        consumedAt: null,
        canceledAt: null,
        workerHostId: null,
        replacementOfId: null,
        targetWorkerHostId: null,
        version: 1,
      }],
    });
    await open(page, setup, {
      path: `/machines/new/by-hand?finish=${ENROLLMENT_ID}`,
    });
    await expect(
      page.getByRole("status").filter({
        hasText: "Bakery has no installer for this system yet.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Get new settings" }))
      .toHaveCount(0);
    expect(setup.replacements).toHaveLength(0);
  });

  test("a failed create says so once and the retry is the same request", async ({ page }) => {
    const setup = newSetup({ failures: 1 });
    await open(page, setup);
    await fillAndShow(page, "retry-box");
    await expect(
      page.getByText("Bakery could not create the settings. Try again."),
    ).toBeVisible();
    await expect(page.getByText("was shown once")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Get new settings" }))
      .toHaveCount(0);
    await expect(page.getByLabel("Name")).toHaveValue("retry-box");
    await shot(page, "machines-wizard-failed");
    await page.getByRole("button", { name: "Show the steps" }).click();
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates).toHaveLength(2);
    expect(setup.creates[1]!.headers()["idempotency-key"]).toBe(
      setup.creates[0]!.headers()["idempotency-key"],
    );
  });

  test("a setup whose settings expired offers new ones", async ({ page }) => {
    const setup = newSetup({ state: "expired" });
    await open(page, setup);
    await fillAndShow(page, "late-box");
    await expect(
      page.getByText(
        "The settings expired. Getting new settings makes a new setup code.",
      ),
    ).toBeVisible();
    await shot(page, "machines-wizard-expired");
    await page.getByRole("button", { name: "Get new settings" }).click();
    await expect(page.getByText(NEW_SETUP_CODE)).toBeVisible();
    expect(setup.replacements).toHaveLength(1);
    expect(setup.replacements[0]!.url()).toContain(
      `/worker-enrollments/${ENROLLMENT_ID}/replacements`,
    );
    expect(setup.replacements[0]!.headers()["idempotency-key"]).toBeTruthy();
    await expect(page.getByText("The settings expired.")).toHaveCount(0);
  });

  test("continuing a setup that was left asks for new settings and keeps its answers", async ({ page }) => {
    const setup = newSetup({
      list: [{
        enrollmentId: ENROLLMENT_ID,
        state: "pending",
        name: "half-done-box",
        os: "linux",
        architecture: "arm64",
        capabilities: ["git", "shell", "web", "model", "claude"],
        slots: 3,
        expiresAt: inMinutes(5),
        consumedAt: null,
        canceledAt: null,
        workerHostId: null,
        replacementOfId: null,
        targetWorkerHostId: null,
        version: 4,
      }],
    });
    await open(page, setup, {
      path: `/machines/new/by-hand?finish=${ENROLLMENT_ID}`,
    });
    await expect(steps(page).first()).toContainText(
      "half-done-box · 3 tasks at once",
    );
    await expect(
      page.getByText(
        "The setup code for half-done-box was shown once and is not available again. Getting new settings cancels the old code and makes a new one.",
      ),
    ).toBeVisible();
    await shot(page, "machines-wizard-continue");
    expect(setup.creates).toHaveLength(0);
    await page.getByRole("button", { name: "Get new settings" }).click();
    await expect(page.getByText(NEW_SETUP_CODE)).toBeVisible();
    expect(setup.replacements).toHaveLength(1);
    const settings = settingsOf(page);
    await expect(settings).toContainText("BAKERY_WORKER_NAME=half-done-box");
    await expect(settings).toContainText("BAKERY_WORKER_SLOTS=3");
    await expect(settings).toContainText("BAKERY_WORKER_AGENT_WORKSPACE=");
    expect(setup.creates).toHaveLength(0);
  });

  test("a Linux setup left from before on a processor the table does not list keeps its steps, with a warning", async ({ page }) => {
    const setup = newSetup({
      list: [{
        enrollmentId: ENROLLMENT_ID,
        state: "pending",
        name: "old-riscv-box",
        os: "linux",
        architecture: "riscv64",
        capabilities: ["git", "shell", "web", "model", "claude"],
        slots: 2,
        expiresAt: inMinutes(5),
        consumedAt: null,
        canceledAt: null,
        workerHostId: null,
        replacementOfId: null,
        targetWorkerHostId: null,
        version: 2,
      }],
    });
    await open(page, setup, {
      path: `/machines/new/by-hand?finish=${ENROLLMENT_ID}`,
    });
    await page.getByRole("button", { name: "Get new settings" }).click();
    await expect(page.getByText(NEW_SETUP_CODE)).toBeVisible();
    await expect(
      page.getByText(
        "Linux riscv64 is not a supported system yet. These are the same steps this machine was set up with.",
      ),
    ).toBeVisible();
    await expect(settingsOf(page)).toContainText(
      "BAKERY_WORKER_NAME=old-riscv-box",
    );
    await expect(page.getByText("Bakery has no installer for this system yet."))
      .toHaveCount(0);
    await shot(page, "machines-wizard-unlisted-steps");
  });

  test("Cancel while waiting returns to Machines", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup);
    await fillAndShow(page, "cancel-box");
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/machines$/);
  });

  test("only an administrator can add a machine", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup, { role: "developer" });
    await expect(
      page.getByText("Only organization administrators can add machines."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Show the steps" }))
      .toHaveCount(0);
    await shot(page, "machines-wizard-member");
    expect(setup.creates).toHaveLength(0);
  });
});
