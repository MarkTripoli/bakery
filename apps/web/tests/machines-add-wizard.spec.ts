import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, type Request, test } from "@playwright/test";
import { shot } from "./helpers/real-api.ts";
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
  page.locator("[data-ui-component=codeBlock]").filter({
    hasText: "BAKERY_SERVER_URL=",
  });

/** A phone shows the systems as cards, a wide screen as a table; the radio is named for each. */
function systemRadio(page: Page, os: string, architecture: string) {
  const phone = test.info().project.name === "mobile";
  return page.getByRole("radio", {
    name: phone ? `${os} · ${architecture}` : `${os} ${architecture}`,
  });
}

test.describe("add a machine wizard", () => {
  test("two steps create one setup and wait for the machine to connect", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
      .catch(() => undefined);
    const setup = newSetup();
    await open(page, setup);
    await expect(page.getByRole("heading", { name: "Add a machine", level: 1 }))
      .toBeVisible();
    await expect(page.getByText("Step 1 of 2 · Name and system")).toBeVisible();
    // The step's name is the progress line's; it is not printed a second time.
    await expect(page.getByRole("heading", { name: "Name and system" }))
      .toHaveCount(0);
    // Two systems can be chosen and none is chosen for the person. The ones
    // that cannot be chosen are one line of text, not rows.
    const phone = test.info().project.name === "mobile";
    if (phone) {
      const cards = page.getByRole("radiogroup", { name: "System" });
      await expect(cards.getByRole("radio")).toHaveCount(2);
      await expect(cards).toContainText("A system service (systemd)");
      await expect(cards).toContainText("Claude Code, Codex, Pi");
      await expect(cards.getByText("Not supported yet")).toHaveCount(0);
    } else {
      const systems = page.getByRole("table", { name: "System" });
      await expect(systems.getByRole("columnheader")).toHaveText([
        "System",
        "System",
        "Processor",
        "Installed as",
        "Coding agents",
      ]);
      await expect(systems.locator("tbody tr")).toHaveCount(2);
      for (const id of ["linux-arm64", "linux-x86_64"]) {
        await expect(systems.locator(`tr[data-system-id="${id}"]`))
          .toContainText("A system service (systemd)");
        await expect(systems.locator(`tr[data-system-id="${id}"]`))
          .toContainText("Claude Code, Codex, Pi");
      }
      await expect(systems.getByText("Not supported yet")).toHaveCount(0);
    }
    await expect(systemRadio(page, "Linux", "arm64")).not.toBeChecked();
    await expect(systemRadio(page, "Linux", "x86_64")).not.toBeChecked();
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
    for (
      const [os, architecture] of [["macOS", "arm64"], ["macOS", "x86_64"]]
    ) {
      await expect(systemRadio(page, os!, architecture!)).toHaveCount(0);
    }
    await expect(page.getByText("Choose the computer you are adding.", {
      exact: true,
    })).toBeVisible();
    await expect(
      page.getByText(
        "Not sure? Run uname -m on the machine: aarch64 is arm64.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Not supported yet: macOS arm64 (Apple silicon), macOS x86_64 (Intel).",
      ),
    ).toBeVisible();
    // Said once: no second caption, no badge.
    await expect(page.getByText("Is your system not supported yet?"))
      .toHaveCount(0);
    await expect(page.getByText("Supported", { exact: true })).toHaveCount(0);
    await shot(page, "machines-wizard-system-none");
    // The old form's words are gone.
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

    // Step 1 refuses an empty name, no system and a bad number of slots, in words.
    const noSystem = "Choose the system of the computer you are adding.";
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Enter a name.")).toBeVisible();
    await expect(page.getByText(noSystem)).toBeVisible();
    await page.getByLabel("Name").fill("build-box-01");
    await page.getByLabel("How many tasks at once").fill("0");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Enter a whole number from 1 to 100."))
      .toBeVisible();
    await page.getByLabel("How many tasks at once").fill("2");
    // With only the system missing, the first row takes focus and the error stays.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(noSystem)).toBeVisible();
    await expect(systemRadio(page, "Linux", "arm64")).toBeFocused();
    await shot(page, "machines-wizard-system-error");
    // Choosing a system takes the error away.
    await systemRadio(page, "Linux", "arm64").check({ force: true });
    await expect(page.getByText(noSystem)).toHaveCount(0);
    await shot(page, "machines-wizard-system");
    const axeSystem = await new AxeBuilder({ page }).analyze();
    expect(axeSystem.violations.map((v) => v.id)).toEqual([]);
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 3: one setup is created, with exactly what the answers say.
    await expect(page.getByText("Step 2 of 2 · Install")).toBeVisible();
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates).toHaveLength(1);
    expect(setup.creates[0]!.headers()["idempotency-key"]).toBeTruthy();
    expect(setup.creates[0]!.postDataJSON()).toEqual({
      name: "build-box-01",
      os: "linux",
      architecture: "arm64",
      capabilities: ["git", "shell", "web", "model", "reviewer"],
      slots: 2,
    });
    await expect(
      page.getByText(
        "The Bakery worker is the program that runs agents on this machine.",
      ),
    ).toBeVisible();
    await expect(page.getByText(/These settings work for 10 minutes\./))
      .toBeVisible();
    for (
      const [n, text] of [
        [1, "Copy the setup code. It is shown once."],
        [
          2,
          "On the machine, save the code in a file that only its owner can read.",
        ],
        [3, "Add these settings to /etc/bakery/worker.env."],
        [4, "Start the Bakery worker."],
      ] as const
    ) {
      await expect(page.getByRole("heading", { name: `${n}. ${text}` }))
        .toBeVisible();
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
    // The value that must change is named, with what to put there.
    await expect(
      page.getByText(
        "Change BAKERY_WORKER_AGENT_WORKSPACE to the folder of the Git repository the coding agents work in on this machine.",
      ),
    ).toBeVisible();
    // The setup code travels in a file; it is not in the settings, and the
    // page keeps it out of the address and the browser's storage.
    await expect(settings).not.toContainText(SETUP_CODE);
    expect(page.url()).not.toContain(SETUP_CODE);
    const stored = await page.evaluate(() =>
      JSON.stringify([
        ...Object.entries(localStorage),
        ...Object.entries(sessionStorage),
      ])
    );
    expect(stored).not.toContain(SETUP_CODE);
    // The wait is a notice, and the page says what leaving costs.
    await expect(
      page.getByRole("status").filter({
        hasText: "Waiting for the machine to connect…",
      }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "If you leave this page the setup code is lost. You can get new settings from Finishing setup on the Machines page.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Back to machines" }))
      .toBeVisible();
    // "harness" is only ever inside a literal setting name (BAKERY_..._HARNESS...).
    const prose = await page.getByTestId("machine-wizard").evaluate((element) =>
      (element as HTMLElement).innerText.replace(/BAKERY_[A-Z0-9_]+/g, "")
    );
    expect(prose).not.toMatch(/harness/i);
    // One Copy for the setup code and one for each block, one state each.
    const copies = page.getByRole("button", { name: "Copy", exact: true });
    await expect(copies).toHaveCount(4);
    await copies.first().click();
    await expect(page.getByRole("button", { name: "Copied", exact: true }))
      .toHaveCount(1);
    await expect(
      page.locator('[data-ui-component="codeBlock"]').filter({
        hasText: "Copied",
      }),
    ).toHaveCount(0);
    await expect(copies).toHaveCount(4, { timeout: 4_000 });
    await shot(page, "machines-wizard-install");
    const axeInstall = await new AxeBuilder({ page }).analyze();
    expect(axeInstall.violations.map((v) => v.id)).toEqual([]);

    setup.state = "consumed";
    await expect(page.getByTestId("machine-add-status")).toHaveText(
      "Connected. Looking for coding agents…",
      { timeout: 30_000 },
    );
    await shot(page, "machines-wizard-connected");
    setup.workerHostId = MACHINE_ID;
    await expect(
      page.getByText("build-box-01 is connected. It found Codex."),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByText("Codex needs you to sign in before it takes work."),
    ).toBeVisible();
    await shot(page, "machines-wizard-connected-ready");
    await page.getByRole("button", { name: "Sign in to Codex" }).click();
    // The machine page opens at that agent with its sign-in ready.
    await expect(page).toHaveURL(new RegExp(`/machines/${MACHINE_ID}`));
    await expect(page.getByTestId("agent-sign-in")).toContainText("Codex");
    await expect(page.getByTestId("agent-sign-in")).toContainText(
      "Who can read this sign-in",
    );
    expect(setup.creates).toHaveLength(1);
  });

  test("macOS is named in one line, never drawn as a choice, and nothing is created for it", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup);
    await page.getByLabel("Name").fill("build-mac-01");
    // Nothing to press for a Mac: it is not a row, only a name in the line.
    for (
      const [os, architecture] of [["macOS", "arm64"], ["macOS", "x86_64"]]
    ) {
      await expect(systemRadio(page, os!, architecture!)).toHaveCount(0);
    }
    const line = page.locator("#machine-wizard-unsupported-systems");
    await expect(line).toContainText("macOS arm64 (Apple silicon)");
    await expect(line).toContainText("macOS x86_64 (Intel)");
    await expect(line).not.toContainText("Linux");
    // Both Linux systems are choices, and neither is chosen for the person.
    await expect(systemRadio(page, "Linux", "arm64")).toBeEnabled();
    await expect(systemRadio(page, "Linux", "x86_64")).toBeEnabled();
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
    await shot(page, "machines-wizard-systems-unsupported");
    const axeSystems = await new AxeBuilder({ page }).analyze();
    expect(axeSystems.violations.map((v) => v.id)).toEqual([]);
    // Continue with no system says so and creates nothing; the name is kept.
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(
      page.getByText("Choose the system of the computer you are adding."),
    ).toBeVisible();
    await expect(page.getByLabel("Name")).toHaveValue("build-mac-01");
    expect(setup.creates).toHaveLength(0);
    await expect(page.getByText("/var/lib/bakery")).toHaveCount(0);
  });

  test("an Intel Linux machine is chosen as x86_64 and its setup says x64, the way the server stores it", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup);
    await page.getByLabel("Name").fill("intel-box-01");
    await systemRadio(page, "Linux", "x86_64").check({ force: true });
    await expect(systemRadio(page, "Linux", "x86_64")).toBeChecked();
    await expect(systemRadio(page, "Linux", "arm64")).not.toBeChecked();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates).toHaveLength(1);
    expect(setup.creates[0]!.postDataJSON()).toMatchObject({
      os: "linux",
      architecture: "x64",
      capabilities: ["git", "shell", "web", "model", "reviewer"],
    });
    // The machine is supported, so its steps carry no warning.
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
    await expect(page.getByRole("button", { name: "Back to machines" }))
      .toBeVisible();
    expect(setup.replacements).toHaveLength(0);
  });

  test("a Linux machine gets its environment file and the command that starts it", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup);
    await page.getByLabel("Name").fill("ci-linux-02");
    await systemRadio(page, "Linux", "arm64").check({ force: true });
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates[0]!.postDataJSON()).toMatchObject({
      os: "linux",
      architecture: "arm64",
      slots: 1,
      capabilities: ["git", "shell", "web", "model", "reviewer"],
    });
    await expect(
      page.locator("[data-ui-component=codeBlock]").filter({
        hasText: "sudo systemctl enable --now bakery-worker",
      }),
    ).toBeVisible();
    await expect(
      page.locator("[data-ui-component=codeBlock]").filter({
        hasText: "cat > /var/lib/bakery/worker/enrollment-token",
      }),
    ).toBeVisible();
    const settings = settingsOf(page);
    await expect(settings).toContainText(
      "BAKERY_WORKER_AGENT_WORKSPACE=/workspace/repository",
    );
    await expect(settings).not.toContainText("_HARNESS");
    await page.getByRole("button", { name: "Back to machines" }).click();
    await expect(page).toHaveURL(/\/machines$/);
  });

  test("a failed create says so once and the retry is the same request", async ({ page }) => {
    const setup = newSetup({ failures: 1 });
    await open(page, setup);
    await page.getByLabel("Name").fill("retry-box");
    await systemRadio(page, "Linux", "arm64").check({ force: true });
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(
      page.getByText("Bakery could not create the settings. Try again."),
    ).toBeVisible();
    // One message and one way on: nothing about a lost code, no disabled button.
    await expect(page.getByText("was shown once")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Get new settings" }))
      .toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toBeEnabled();
    await shot(page, "machines-wizard-failed");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText(SETUP_CODE)).toBeVisible();
    expect(setup.creates).toHaveLength(2);
    // The same idempotency key: a retry can never make two setups.
    expect(setup.creates[1]!.headers()["idempotency-key"]).toBe(
      setup.creates[0]!.headers()["idempotency-key"],
    );
  });

  test("a setup whose settings expired offers new ones", async ({ page }) => {
    const setup = newSetup({ state: "expired" });
    await open(page, setup);
    await page.getByLabel("Name").fill("late-box");
    await systemRadio(page, "Linux", "arm64").check({ force: true });
    await page.getByRole("button", { name: "Continue" }).click();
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
    await expect(page.getByText("Step 2 of 2 · Install")).toBeVisible();
    // What the button does: it ends the old code and makes a new one.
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

  test("only an administrator can add a machine", async ({ page }) => {
    const setup = newSetup();
    await open(page, setup, { role: "developer" });
    await expect(page.getByText("Only administrators can add machines"))
      .toBeVisible();
    await expect(
      page.getByText("Ask an organization administrator to add one."),
    )
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
    await shot(page, "machines-wizard-member");
    expect(setup.creates).toHaveLength(0);
  });
});
