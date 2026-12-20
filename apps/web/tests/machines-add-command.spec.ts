import { AxeBuilder } from "@axe-core/playwright";
import {
  expect,
  type Locator,
  type Page,
  type Request,
  test,
} from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { shot } from "./helpers/real-api.ts";
import { still } from "./helpers/stills.ts";

const ENROLLMENT_ID = "00000000-0000-4000-8000-0000000000e1";
const SECOND_ENROLLMENT_ID = "00000000-0000-4000-8000-0000000000e2";
const MACHINE_ID = "00000000-0000-4000-8000-0000000000a1";
const COMMAND =
  "npx -y http://127.0.0.1/v1/worker/link.tgz link --server http://127.0.0.1 --code ABCD-2345";
const NEW_COMMAND =
  "npx -y http://127.0.0.1/v1/worker/link.tgz link --server http://127.0.0.1 --code WXYZ-6789";
const inMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

type Fixture = {
  state: "pending" | "consumed" | "canceled" | "expired";
  expiresAt: string;
  workerHostId: string | null;
  readiness: "ready" | "needs_attention" | "checking";
  creates: Request[];
  cancels: Request[];
  replacements: Request[];
  failures: number;
  nameRefusals: number;
  agents: { key: string; signIn: "signed_in" | "signed_out" }[] | null;
  readFailures: number;
  reads: number;
  list: unknown[];
  replacementGone: boolean;
  release: string | null;
};

function fixture(over: Partial<Fixture> = {}): Fixture {
  return {
    state: "pending",
    expiresAt: inMinutes(10),
    workerHostId: null,
    readiness: "ready",
    creates: [],
    cancels: [],
    replacements: [],
    failures: 0,
    nameRefusals: 0,
    agents: [{ key: "claude_code", signIn: "signed_out" }],
    readFailures: 0,
    reads: 0,
    list: [],
    replacementGone: false,
    release: "0.1.0-rc.1",
    ...over,
  };
}

const releaseFields = (f: Fixture) => ({
  workerReleaseState: f.release === null ? "none" : "published",
  workerRelease: f.release,
});

const worker = (f: Fixture) => ({
  id: MACHINE_ID,
  principalId: "00000000-0000-4000-8000-0000000000b0",
  name: "build-box-01",
  os: "linux",
  architecture: "arm64",
  capabilities: ["git", "shell", "web", "model", "claude"],
  toolchainVersions: {},
  slots: 2,
  status: "online",
  desiredMode: "accepting",
  connectivity: "online",
  readiness: f.readiness,
  readinessReason: f.readiness === "needs_attention" ? "check_failed" : null,
  failedCheckIds: f.readiness === "needs_attention" ? ["c1"] : [],
  lastHeartbeatAt: new Date().toISOString(),
  activeAttemptCount: 0,
  credentialGeneration: 1,
  archivedAt: null,
  cleanup: { state: "not_requested", requestedAt: null, confirmedAt: null },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  version: 1,
});

const COMPONENT_KEYS: Record<string, string> = {
  claude_code: "harness.claude",
  codex: "harness.codex",
};

const component = (
  agent: NonNullable<Fixture["agents"]>[number],
  index: number,
) => ({
  id: `00000000-0000-4000-8000-0000000000d${index}`,
  componentKey: COMPONENT_KEYS[agent.key],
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
  agentKey: agent.key,
  signIn: agent.signIn,
  support: "supported",
  supportedRange: ">=1.0.0",
});

async function open(
  page: Page,
  f: Fixture,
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
        f.creates.push(route.request());
        if (f.nameRefusals > 0) {
          f.nameRefusals -= 1;
          return route.fulfill({
            status: 400,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "Validation failed",
              status: 400,
              code: "VALIDATION_FAILED",
              detail: "The request is invalid.",
              retryable: false,
              requestId: "00000000-0000-4000-8000-0000000000f2",
              traceId: "0123456789abcdef0123456789abcdef",
              issues: [{
                path: "/name",
                code: "machine_name_taken",
                message: "Another machine already uses this name.",
              }],
            }),
          });
        }
        if (f.failures > 0) {
          f.failures -= 1;
          return route.fulfill({
            status: 500,
            contentType: "application/problem+json",
            body: JSON.stringify({
              type: "about:blank",
              title: "x",
              status: 500,
              code: "INTERNAL_ERROR",
            }),
          });
        }
        return route.fulfill(json({
          enrollmentId: ENROLLMENT_ID,
          enrollmentToken: "fixture-setup-code-0001",
          expiresAt: f.expiresAt,
          linkCode: "ABCD-2345",
          command: COMMAND,
          ...releaseFields(f),
        }, 201));
      }
      return route.fulfill(json({ items: f.list, nextCursor: null }));
    },
  );
  await page.route(
    (url) => url.pathname.endsWith("/replacements"),
    (route) => {
      f.replacements.push(route.request());
      if (f.replacementGone) {
        return route.fulfill({
          status: 404,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "https://bakery.dev/problems/resource-not-found",
            title: "Not found",
            status: 404,
            code: "RESOURCE_NOT_FOUND",
            detail: "The resource was not found.",
            requestId: "00000000-0000-4000-8000-0000000000f1",
            traceId: "0123456789abcdef0123456789abcdef",
            retryable: false,
          }),
        });
      }
      return route.fulfill(json({
        enrollmentId: SECOND_ENROLLMENT_ID,
        enrollmentToken: "fixture-setup-code-0002",
        expiresAt: inMinutes(10),
        linkCode: "WXYZ-6789",
        command: NEW_COMMAND,
        ...releaseFields(f),
      }, 201));
    },
  );
  await page.route(
    (url) => /^\/v1\/worker-enrollments\/[0-9a-f-]{36}$/.test(url.pathname),
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/").pop();
      const second = id === SECOND_ENROLLMENT_ID;
      if (route.request().method() === "PATCH") {
        f.cancels.push(route.request());
        return route.fulfill(json({
          enrollmentId: id,
          organizationId: MOCK_ORGANIZATION_ID,
          state: "canceled",
          expiresAt: f.expiresAt,
          workerHostId: null,
          worker: null,
          version: 2,
          snapshotCursor: null,
        }));
      }
      f.reads += 1;
      if (f.readFailures > 0) {
        return route.fulfill({
          status: 500,
          contentType: "application/problem+json",
          body: JSON.stringify({
            type: "about:blank",
            title: "x",
            status: 500,
            code: "INTERNAL_ERROR",
          }),
        });
      }
      return route.fulfill(json({
        enrollmentId: id,
        organizationId: MOCK_ORGANIZATION_ID,
        state: second ? "pending" : f.state,
        expiresAt: second ? inMinutes(10) : f.expiresAt,
        workerHostId: second ? null : f.workerHostId,
        worker: null,
        version: 1,
        snapshotCursor: null,
      }));
    },
  );
  await page.route(
    (url) => /^\/v1\/workers\/[0-9a-f-]{36}$/.test(url.pathname),
    (route) => route.fulfill(json(worker(f))),
  );
  await page.route(
    (url) => /^\/v1\/workers\/[0-9a-f-]{36}\/components$/.test(url.pathname),
    (route) =>
      route.fulfill(json({
        items: (f.agents ?? []).map(component),
        nextCursor: null,
      })),
  );
  await page.route(
    (url) =>
      /^\/v1\/workers\/[0-9a-f-]{36}\/provider-bindings$/.test(url.pathname),
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(
    (url) => url.pathname === "/v1/workers",
    (route) => route.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.goto(options.path ?? "/machines/new");
}

async function getTheCommand(page: Page) {
  await page.getByRole("button", { name: "Show the command" }).click();
}

const status = (page: Page) => page.getByTestId("machine-add-status");

const steps = (page: Page) =>
  page.getByRole("list", { name: "Add a machine" }).locator(":scope > li");

const checks = (page: Page) =>
  page.getByRole("list", { name: "What Bakery checks" }).locator(":scope > li");

const checkWords = async (page: Page) => {
  const text = async (locator: Locator) =>
    (await locator.count()) === 0
      ? ""
      : (await locator.first().innerText()).replace(/\s+/g, " ").trim();
  return Promise.all(
    (await checks(page).all()).map(async (row) =>
      [
        await text(row.locator("[data-slot=step-item-title]")),
        await text(row.locator("[data-slot=step-item-action]")),
        await text(row.locator("[data-slot=step-item-summary]")),
        await text(row.locator("[data-slot=step-item-detail]")),
      ].filter((part) => part !== "").join(" · ")
    ),
  );
};

test.describe("add a machine with one command", () => {
  test("with no published release the page says a new computer cannot be set up", async ({ page }) => {
    await open(page, fixture({ release: null }));
    await getTheCommand(page);
    await expect(
      page.getByText("There is no worker release this command can install"),
    )
      .toContainText("it cannot set up a new computer");
    await expect(page.getByText("the newest published release")).toHaveCount(0);
    const command = await page.locator("[data-slot=code-block]")
      .boundingBox();
    expect(command!.x + command!.width).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
    await shot(page, "add-machine-no-release");
  });

  test("the settings, then the command, then listening", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await expect(
      page.getByRole("heading", { name: "Add a machine", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(
      "Run one command on a Linux computer. It links itself to",
      { exact: false },
    )).toBeVisible();
    await expect(steps(page)).toHaveCount(3);
    await expect(steps(page).nth(0)).toContainText("Settings");
    await expect(steps(page).nth(1)).toContainText("Run this on the machine");
    await expect(steps(page).nth(2)).toContainText("What Bakery checks");
    await still(page, "add-form");
    await expect(page.getByRole("button", { name: "Done" })).toBeDisabled();
    await page.getByLabel("Name").fill("build-box-01");
    await page.getByLabel("Tasks at once").fill("2");
    await getTheCommand(page);
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      COMMAND,
    );
    expect(
      await page.locator("[data-slot=code-block]").evaluate((block) =>
        block.scrollWidth <= block.clientWidth
      ),
    ).toBe(true);
    expect(f.creates).toHaveLength(1);
    const sent = f.creates[0]!.postDataJSON();
    expect(sent.name).toBe("build-box-01");
    expect(sent.slots).toBe(2);
    expect(sent.os).toBeUndefined();
    expect(sent.architecture).toBeUndefined();
    expect(sent.capabilities).toEqual([
      "git",
      "shell",
      "web",
      "model",
      "reviewer",
    ]);
    await expect(steps(page).first()).toContainText(
      "build-box-01 · 2 tasks at once",
    );
    await expect(page.getByRole("button", { name: "Show the command" }))
      .toHaveCount(0);
    await expect(page.getByRole("button", { name: "Change" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Copy command" }))
      .toBeVisible();
    await expect(page.getByText("Copy it now. Bakery shows it only once."))
      .toBeVisible();
    await expect(status(page)).toHaveText("Listening for the machine…");
    await expect(page.getByTestId("machine-add-left")).toHaveText(
      "Works for 10 more minutes",
    );
    expect(await checkWords(page)).toEqual([
      "Machine connected · Waiting",
      "Git and a shell work · Waiting",
      "Coding agents found · Waiting",
      "Coding agents signed in · Waiting",
    ]);
    await expect(page.getByRole("link", {
      name: "Machine shows a code? Link it with the code",
    })).toHaveAttribute("href", "/machines/link");
    await expect(page.getByRole("link", {
      name: "Can't run the command? Set it up by hand.",
    })).toHaveAttribute("href", "/machines/new/by-hand");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Done" })).toBeDisabled();
    await still(page, "add-command-waiting");
    const axe = await new AxeBuilder({ page }).include(
      '[data-testid="machine-add"]',
    ).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
  });

  test("Name and Tasks at once stay when switching to setting it up by hand and back", async ({ page }) => {
    await open(page, fixture());
    await page.getByLabel("Name").fill("build-box-01");
    await page.getByLabel("Tasks at once").fill("4");
    await page.getByRole("link", {
      name: "Can't run the command? Set it up by hand.",
    }).click();
    await expect(page).toHaveURL(/\/machines\/new\/by-hand/);
    await expect(page.getByLabel("Name")).toHaveValue("build-box-01");
    await expect(page.getByLabel("Tasks at once")).toHaveValue("4");
    await still(page, "add-by-hand-kept");
    await page.goBack();
    await expect(page).toHaveURL(/\/machines\/new$/);
    await expect(page.getByLabel("Name")).toHaveValue("build-box-01");
    await expect(page.getByLabel("Tasks at once")).toHaveValue("4");
    await still(page, "add-command-kept");
  });

  test("Cancel forgets the typed Name and Tasks at once for the next machine", async ({ page }) => {
    await open(page, fixture());
    await page.getByLabel("Name").fill("build-box-02");
    await page.getByLabel("Tasks at once").fill("3");
    await getTheCommand(page);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/machines$/);
    await page.goto("/machines/new");
    await expect(page.getByLabel("Name")).not.toHaveValue("build-box-02");
    await expect(page.getByLabel("Tasks at once")).not.toHaveValue("3");
  });

  test("the countdown reads minutes, then m:ss in the last minute", async ({ page }) => {
    const f = fixture({
      expiresAt: new Date(Date.now() + 45_000).toISOString(),
    });
    await open(page, f);
    await getTheCommand(page);
    await expect(page.getByTestId("machine-add-left")).toHaveText(
      /^Works for 0:\d\d more$/,
    );
  });

  test("no coding agent is asked, and a name is optional", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await expect(page.getByRole("radio", { name: /Claude Code|Codex|Pi/ }))
      .toHaveCount(0);
    await getTheCommand(page);
    await expect(page.locator("[data-slot=code-block]")).toBeVisible();
    expect(f.creates[0]!.postDataJSON().name).toBeUndefined();
    await expect(steps(page).first()).toContainText(
      "Named after the computer · 1 task at once",
    );
  });

  test("still waiting after two minutes says what to do", async ({ page }) => {
    const f = fixture();
    await page.clock.install({ time: new Date() });
    await open(page, f);
    await getTheCommand(page);
    await expect(status(page)).toHaveText("Listening for the machine…");
    await page.clock.fastForward(125_000);
    await expect(
      page.getByText(
        "Still listening. Check the command finished without errors and that the machine can reach",
        { exact: false },
      ),
    ).toBeVisible();
    await still(page, "add-still-listening");
  });

  test("connected, then the checks and the one sign-in left", async ({ page }) => {
    const f = fixture({ agents: [] });
    await open(page, f);
    await getTheCommand(page);
    f.state = "consumed";
    f.workerHostId = MACHINE_ID;
    f.readiness = "checking";
    await expect(status(page)).toHaveText(
      "Connected. Checking the machine…",
      { timeout: 20_000 },
    );
    await expect(page.locator("[data-slot=code-block]")).toHaveCount(0);
    expect(await checkWords(page)).toEqual([
      "Machine connected · Passed",
      "Git and a shell work · Checking",
      "Coding agents found · Checking",
      "Coding agents signed in · Checking",
    ]);
    await expect(page.getByRole("button", { name: "Done" })).toBeDisabled();
    await still(page, "add-checking");
    await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    f.agents = [{ key: "claude_code", signIn: "signed_out" }];
    f.readiness = "ready";
    await expect(status(page)).toHaveText(
      "Needs attention. Open build-box-01",
      { timeout: 20_000 },
    );
    expect(await checkWords(page)).toEqual([
      "Machine connected · Passed",
      "Git and a shell work · Passed",
      "Coding agents found · Passed · Claude Code",
      "Coding agents signed in · Failed · Claude Code needs you to sign in before it takes work. Sign in to Claude Code",
    ]);
    await expect(page.getByRole("button", { name: "Sign in to Claude Code" }))
      .toBeVisible();
    await expect(page.getByRole("button", { name: "Done" })).toBeEnabled();
    await expect(page.getByTestId("machine-add-other")).toHaveCount(0);
    await still(page, "add-signin");
    await expect(page.getByTestId("machine-add-left")).toHaveCount(0);
  });

  test("every agent signed in passes every check, and Done opens the machine", async ({ page }) => {
    const f = fixture({
      agents: [
        { key: "claude_code", signIn: "signed_in" },
        { key: "codex", signIn: "signed_in" },
      ],
    });
    await open(page, f);
    await getTheCommand(page);
    f.state = "consumed";
    f.workerHostId = MACHINE_ID;
    await expect(status(page)).toHaveText("build-box-01 is ready.", {
      timeout: 20_000,
    });
    expect(await checkWords(page)).toEqual([
      "Machine connected · Passed",
      "Git and a shell work · Passed",
      "Coding agents found · Passed · Claude Code and Codex",
      "Coding agents signed in · Passed",
    ]);
    await expect(page.getByRole("button", { name: /Sign in/ })).toHaveCount(0);
    await still(page, "add-ready");
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page).toHaveURL(new RegExp(`/machines/${MACHINE_ID}`));
  });

  test("two agents to sign in are named once, with no single sign-in button", async ({ page }) => {
    const f = fixture({
      agents: [
        { key: "claude_code", signIn: "signed_out" },
        { key: "codex", signIn: "signed_out" },
      ],
    });
    await open(page, f);
    await getTheCommand(page);
    f.state = "consumed";
    f.workerHostId = MACHINE_ID;
    await expect(
      page.getByText(
        "Claude Code and Codex need you to sign in before they take work.",
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: /Sign in/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Done" })).toBeEnabled();
  });

  test("a failed check says needs attention and Done still opens the machine", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await getTheCommand(page);
    f.state = "consumed";
    f.workerHostId = MACHINE_ID;
    f.readiness = "needs_attention";
    await expect(status(page)).toHaveText(
      "Needs attention. Open build-box-01",
      { timeout: 20_000 },
    );
    await expect(page.locator("[data-slot=code-block]")).toHaveCount(0);
    expect(await checkWords(page)).toEqual([
      "Machine connected · Passed",
      "Git and a shell work · Failed · Git or a shell did not work on this machine. Open the machine to see what it said.",
      "Coding agents found · Not checked",
      "Coding agents signed in · Not checked",
    ]);
    await expect(page.getByRole("button", { name: "Done" })).toBeEnabled();
    await expect(page.getByText("Git or a shell did not work on this machine."))
      .toBeVisible();
    await expect(steps(page).first()).toContainText("Step 1, done");
    await expect(steps(page).nth(2)).toContainText("Step 3, needs attention");
    await still(page, "add-attention");
  });

  test("Cancel cancels the waiting command and returns to Machines", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await getTheCommand(page);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/machines$/);
    expect(f.cancels).toHaveLength(1);
  });

  test("a command that expired unused is not drawn; Get a new command makes another", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await getTheCommand(page);
    f.state = "expired";
    await expect(page.getByText("This command expired before it was used."))
      .toBeVisible({ timeout: 20_000 });
    await expect(page.locator("[data-slot=code-block]")).toHaveCount(0);
    expect(await checkWords(page)).toEqual([
      "Machine connected · Waiting",
      "Git and a shell work · Waiting",
      "Coding agents found · Waiting",
      "Coding agents signed in · Waiting",
    ]);
    await still(page, "add-expired");
    await page.getByRole("button", { name: "Get a new command" }).click();
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      NEW_COMMAND,
    );
    expect(f.replacements).toHaveLength(1);
  });

  test("a canceled setup before the sweep makes a new command", async ({ page }) => {
    const f = fixture();
    await open(page, f);
    await getTheCommand(page);
    f.state = "canceled";
    await page.getByRole("button", { name: "Get a new command" }).click();
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      NEW_COMMAND,
    );
    expect(f.replacements).toHaveLength(1);
  });

  for (const state of ["expired", "canceled"] as const) {
    test(`a ${state} setup removed after 30 days says so and goes back`, async ({ page }) => {
      const f = fixture({ replacementGone: true });
      await open(page, f);
      await page.getByLabel("Name").fill("build-box-01");
      await getTheCommand(page);
      f.state = state;
      await page.getByRole("button", { name: "Get a new command" }).click();
      await expect(
        page.getByText("This setup was cancelled or finished elsewhere."),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
        0,
      );
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Back to Machines" }))
        .toBeFocused();
      await still(page, "add-gone");
      await expect(page.locator("[data-slot=code-block]")).toHaveCount(
        0,
      );
      await page.getByRole("button", { name: "Back to Machines" }).click();
      await expect(page).toHaveURL(/\/machines$/);
      expect(f.replacements).toHaveLength(1);
    });
  }

  test("came back later: the command is not shown again, and a new one can be made", async ({ page }) => {
    const f = fixture({
      list: [{
        enrollmentId: ENROLLMENT_ID,
        state: "pending",
        name: "build-box-01",
        os: null,
        architecture: null,
        capabilities: ["git", "shell", "web", "model", "claude"],
        slots: 2,
        expiresAt: inMinutes(5),
        consumedAt: null,
        canceledAt: null,
        workerHostId: null,
        replacementOfId: null,
        targetWorkerHostId: null,
        version: 1,
      }],
    });
    await open(page, f, { path: `/machines/new?finish=${ENROLLMENT_ID}` });
    await expect(
      page.getByText("The command was shown once and can't be shown again."),
    ).toBeVisible();
    await expect(steps(page).first()).toContainText(
      "build-box-01 · 2 tasks at once",
    );
    await still(page, "add-lost");
    await expect(page.locator("[data-slot=code-block]")).toHaveCount(0);
    await page.getByRole("button", { name: "Get a new command" }).click();
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      NEW_COMMAND,
    );
  });

  test("a command that could not be made says so under Show the command, which makes it again", async ({ page }) => {
    const f = fixture({ failures: 1 });
    await open(page, f);
    await getTheCommand(page);
    const retry = steps(page).first().getByRole("button", {
      name: "Show the command",
    });
    await expect(
      steps(page).first().getByText("Bakery could not make the command."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
    await expect(page.getByTestId("machine-add-status")).toHaveCount(0);
    await still(page, "add-failed");
    await expect(retry).toBeFocused();
    expect(f.creates).toHaveLength(1);
    await retry.click();
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      COMMAND,
    );
    expect(f.creates).toHaveLength(2);
  });

  test("a name the server refuses is named under its field and the form stays", async ({ page }) => {
    const f = fixture({ nameRefusals: 1 });
    await open(page, f);
    await page.getByLabel("Name", { exact: false }).first().fill("build box");
    await getTheCommand(page);
    await expect(page.getByText("Another machine already uses this name."))
      .toBeVisible();
    await expect(page.locator("#machine-add-name")).toBeFocused();
    await expect(page.locator("#machine-add-name")).toHaveValue("build box");
    await expect(page.getByText("Bakery could not make the command."))
      .toHaveCount(0);
    await shot(page, "machine-name-refused");
    await still(page, "add-name-refused");
    await page.locator("#machine-add-name").fill("build box 2");
    await expect(page.getByText("Another machine already uses this name."))
      .toHaveCount(0);
    await getTheCommand(page);
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      COMMAND,
    );
    expect(f.creates).toHaveLength(2);
  });

  test("a command made but not readable says so in step 2 and Try again only reads again", async ({ page }) => {
    const f = fixture({ readFailures: 1000 });
    await open(page, f);
    await getTheCommand(page);
    const message = "Bakery made the command but could not show it.";
    const retry = steps(page).nth(1).getByRole("button", { name: "Try again" });
    await expect(steps(page).nth(1).getByText(message)).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(page.locator("[data-slot=code-block]")).toHaveCount(0);
    expect(f.creates).toHaveLength(1);
    const readsBefore = f.reads;
    f.readFailures = 0;
    await retry.click();
    await expect(page.locator("[data-slot=code-block]")).toContainText(
      COMMAND,
    );
    await expect(page.getByText(message)).toHaveCount(0);
    expect(f.reads).toBeGreaterThan(readsBefore);
    expect(f.creates).toHaveLength(1);
  });

  test("only an administrator can add a machine", async ({ page }) => {
    await open(page, fixture(), { role: "developer" });
    await expect(
      page.getByText("Only organization administrators can add machines."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Show the command" }))
      .toHaveCount(0);
    await still(page, "add-not-admin");
    await page.getByRole("button", { name: "Back to Machines" }).click();
    await expect(page).toHaveURL(/\/machines$/);
  });
});
