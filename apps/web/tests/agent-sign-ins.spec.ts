import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  MOCK_PRINCIPAL_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { shot } from "./helpers/real-api.ts";

const ANA_ID = "00000000-0000-4000-8000-0000000000a1";
const GRACE_ID = "00000000-0000-4000-8000-0000000000a2";
const MACHINE_ID = "00000000-0000-4000-8000-0000000000c1";

type Row = {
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

type Fixture = {
  rows: Row[];
  reads: { q: string | null; status: string | null; cursor: string | null }[];
  writes: { path: string; idempotencyKey: string | null }[];
  failNextWrite: boolean;
  listStatus: number;
  pageSize: number;
};

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const problem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: `https://bakery.example/problems/${code.toLowerCase()}`,
    title: code,
    detail: code,
    status,
    code,
    retryable: false,
    requestId: "00000000-0000-4000-8000-0000000000e1",
    traceId: "00000000-0000-4000-8000-0000000000e2",
  }),
});

const row = (id: number, overrides: Partial<Row> = {}): Row => ({
  id: `00000000-0000-4000-8000-00000000d${String(id).padStart(3, "0")}`,
  workerHostId: MACHINE_ID,
  machineName: "Studio Mac",
  personId: ANA_ID,
  personName: "Ana Rivera",
  mine: false,
  modelProviderAccountId: null,
  agentKey: "claude_code",
  provider: "anthropic",
  plan: "max",
  status: "signed_in",
  lastCheckedAt: "2026-11-30T09:00:00.000Z",
  changeKind: null,
  changedById: null,
  changedByName: null,
  changedAt: null,
  ...overrides,
});

const seeded = (): Row[] => [
  row(1, {
    personId: MOCK_PRINCIPAL_ID,
    personName: "Fixture Admin",
    mine: true,
    agentKey: "codex",
    provider: "openai",
    plan: "pro",
  }),
  row(2),
  row(3, {
    personId: GRACE_ID,
    personName: "Grace Hopper",
    agentKey: "codex",
    provider: "openai",
    plan: "plus",
    status: "signed_out",
    lastCheckedAt: null,
  }),
  row(4, {
    personName: "Ana Rivera",
    agentKey: "pi",
    provider: "other",
    plan: null,
    status: "off",
    changeKind: "turned_off",
    changedById: MOCK_PRINCIPAL_ID,
    changedByName: "Fixture Admin",
    changedAt: "2026-11-29T15:00:00.000Z",
  }),
];

async function signInsFixture(
  page: Page,
  options: {
    rows?: Row[];
    role?: "admin" | "developer";
    listStatus?: number;
    pageSize?: number;
  } = {},
): Promise<Fixture> {
  const state: Fixture = {
    rows: options.rows ?? seeded(),
    reads: [],
    writes: [],
    failNextWrite: false,
    listStatus: options.listStatus ?? 200,
    pageSize: options.pageSize ?? 50,
  };
  await mockAuthenticatedSession(page);
  const empty = (route: Route) =>
    route.fulfill(json({ items: [], nextCursor: null }));
  for (
    const pattern of [
      `**/v1/organizations/${MOCK_ORGANIZATION_ID}/**`,
      "**/v1/access-tokens**",
      "**/v1/access-bindings**",
      "**/v1/applications**",
      "**/v1/repositories**",
    ]
  ) await page.route(pattern, empty);
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}`,
    (route) =>
      route.fulfill(json({
        id: MOCK_ORGANIZATION_ID,
        name: "Fixture Org",
        slug: "fixture-org",
        logo: null,
        metadata: {},
        defaultLocale: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        version: 1,
      })),
  );
  await page.route(
    `**/v1/organizations/${MOCK_ORGANIZATION_ID}/effective-access`,
    (route) =>
      route.fulfill(json({
        organizationId: MOCK_ORGANIZATION_ID,
        role: options.role ?? "admin",
        capabilities: ["task:read"],
      })),
  );
  await page.route("**/v1/provider-bindings**", (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q");
    const status = url.searchParams.get("status");
    const cursor = url.searchParams.get("cursor");
    state.reads.push({ q, status, cursor });
    if (state.listStatus !== 200) {
      return route.fulfill(problem(state.listStatus, "INTERNAL"));
    }
    const matching = state.rows.filter((item) =>
      (q === null ||
        `${item.personName} ${item.machineName}`.toLowerCase().includes(
          q.toLowerCase(),
        )) && (status === null || item.status === status)
    );
    const start = cursor === null ? 0 : Number(cursor);
    const items = matching.slice(start, start + state.pageSize);
    const next = start + state.pageSize;
    return route.fulfill(json({
      items,
      nextCursor: next < matching.length ? String(next) : null,
    }));
  });
  await page.route(
    /\/v1\/workers\/[^/]+\/provider-bindings\/([^/]+)\/(turn-offs|turn-ons|sign-outs)$/,
    (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      state.writes.push({
        path,
        idempotencyKey: request.headers()["idempotency-key"] ?? null,
      });
      if (state.failNextWrite) {
        state.failNextWrite = false;
        return route.fulfill(problem(500, "INTERNAL"));
      }
      const [, bindingId, action] = path.match(
        /provider-bindings\/([^/]+)\/(turn-offs|turn-ons|sign-outs)$/,
      )!;
      const target = state.rows.find((item) => item.id === bindingId);
      if (target === undefined) {
        return route.fulfill(problem(404, "RESOURCE_NOT_FOUND"));
      }
      const when = "2026-12-01T06:00:00.000Z";
      if (action === "turn-ons") {
        Object.assign(target, {
          status: "signed_in",
          changeKind: null,
          changedById: null,
          changedByName: null,
          changedAt: null,
        });
      } else {
        Object.assign(target, {
          status: action === "turn-offs" ? "off" : "signed_out",
          changeKind: action === "turn-offs" ? "turned_off" : "signed_out",
          changedById: MOCK_PRINCIPAL_ID,
          changedByName: "Fixture Admin",
          changedAt: when,
        });
      }
      return route.fulfill(json({
        id: target.id,
        workerHostId: target.workerHostId,
        componentKey: "harness.claude",
        provider: target.provider,
        billingRoute: "subscription",
        paymentMethodSupported: true,
        enabled: target.status !== "off",
        authMode: "host_native",
        credentialLocation: "harness_host",
        modelProviderAccountId: null,
        authGeneration: 1,
        lastCheckedAt: target.lastCheckedAt,
        safeProblem: null,
      }));
    },
  );
  return state;
}

const choose = (page: Page, name: string) =>
  page.getByRole("navigation", { name: /^More for / }).getByRole("button", {
    name,
  }).click();

const openMenu = async (page: Page, person: string, agent: string) => {
  await page.getByRole("button", {
    name: new RegExp(`More for ${person}'s ${agent} account`),
  }).click();
};

for (
  const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("still: an admin sees every sign-in with its person, plan, machine and status", async ({ page }) => {
      await signInsFixture(page);
      await page.goto("/settings/agent-sign-ins");
      await expect(page.getByRole("heading", { name: "Agent sign-ins" }))
        .toBeVisible();
      const rows = page.locator("[data-sign-in]");
      await expect(rows).toHaveCount(4);
      await expect(rows.nth(0)).toContainText("You");
      await expect(rows.nth(1)).toContainText("Ana Rivera");
      await expect(rows.nth(1)).toContainText("Claude Max");
      await expect(rows.nth(1)).toContainText("Studio Mac");
      await expect(rows.nth(2)).toContainText("Signed out");
      await expect(rows.nth(2)).toContainText("Not checked yet");
      await expect(rows.nth(3)).toContainText("Off");
      await expect(rows.nth(3)).toContainText("You turned this off");
      await shot(page, "agent-sign-ins-list");
    });

    test("your own row has no admin actions, only a way to Accounts in its More menu", async ({ page }) => {
      await signInsFixture(page);
      await page.goto("/settings/agent-sign-ins");
      const mine = page.locator("[data-sign-in]").first();
      await mine.getByRole("button", { name: /More for your/ }).click();
      const menu = page.getByRole("navigation", { name: /^More for your/ });
      await expect(menu.getByRole("link", { name: "Open Accounts" }))
        .toHaveAttribute("href", /\/machines\/[^/]+\/accounts$/);
      await expect(menu.getByRole("link")).toHaveCount(1);
      await expect(menu.getByRole("button")).toHaveCount(0);
    });

    test("Turn off asks first, says what happens, then turns the sign-in off", async ({ page }) => {
      const fixture = await signInsFixture(page);
      await page.goto("/settings/agent-sign-ins");
      await openMenu(page, "Ana Rivera", "Claude Code");
      await choose(page, "Turn off");
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText(
        "Turn off Ana Rivera's Claude Code account here?",
      );
      await expect(dialog).toContainText("Nothing is signed out");
      await shot(page, "agent-sign-ins-turn-off");
      expect(fixture.writes).toEqual([]);
      await dialog.getByRole("button", { name: "Turn off" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator("[data-sign-in]").nth(1)).toContainText("Off");
      expect(fixture.writes).toHaveLength(1);
      expect(fixture.writes[0].path).toMatch(/\/turn-offs$/);
      expect(fixture.writes[0].idempotencyKey).not.toBeNull();
    });

    test("Cancel leaves the sign-in as it was", async ({ page }) => {
      const fixture = await signInsFixture(page);
      await page.goto("/settings/agent-sign-ins");
      await openMenu(page, "Ana Rivera", "Claude Code");
      await choose(page, "Sign out");
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      expect(fixture.writes).toEqual([]);
    });

    test("Turn on needs no confirmation and clears the change line", async ({ page }) => {
      const fixture = await signInsFixture(page);
      await page.goto("/settings/agent-sign-ins");
      await openMenu(page, "Ana Rivera", "Pi");
      await choose(page, "Turn on");
      const target = page.locator("[data-sign-in]").nth(3);
      await expect(target).toContainText("Signed in");
      await expect(target).not.toContainText("You turned this off");
      expect(fixture.writes).toHaveLength(1);
      expect(fixture.writes[0].path).toMatch(/\/turn-ons$/);
    });

    test("Sign out names the person and the machine, and a failed write is said in the dialog", async ({ page }) => {
      const fixture = await signInsFixture(page);
      fixture.failNextWrite = true;
      await page.goto("/settings/agent-sign-ins");
      await openMenu(page, "Ana Rivera", "Claude Code");
      await choose(page, "Sign out");
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText(
        "Sign out Ana Rivera's Claude Code account?",
      );
      await expect(dialog).toContainText("Studio Mac");
      await dialog.getByRole("button", { name: "Sign out" }).click();
      await expect(dialog).toContainText("could not make that change");
      await dialog.getByRole("button", { name: "Sign out" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator("[data-sign-in]").nth(1)).toContainText(
        "Fixture Admin signed this out".replace("Fixture Admin", "You"),
      );
      expect(fixture.writes.map((write) => write.path.split("/").pop()))
        .toEqual(["sign-outs", "sign-outs"]);
    });

    test("search and the status filter ask the server, and Clear search restores the list", async ({ page }) => {
      const fixture = await signInsFixture(page);
      await page.goto("/settings/agent-sign-ins");
      await page.getByLabel("Search people and machines").fill("grace");
      await expect(page.locator("[data-sign-in]")).toHaveCount(1);
      expect(fixture.reads.at(-1)?.q).toBe("grace");
      await page.getByLabel("Search people and machines").fill("zzz");
      await expect(page.getByText("No sign-ins match.")).toBeVisible();
      await page
        .getByRole("button", { name: "Clear search" })
        .and(page.locator('[data-ui-component="button"]'))
        .click();
      await expect(page.locator("[data-sign-in]")).toHaveCount(4);
      await page.getByLabel("Status").selectOption("attention");
      await expect(page.locator("[data-sign-in]")).toHaveCount(1);
      expect(fixture.reads.at(-1)?.status).toBe("signed_out");
    });

    test("a long list is read a page at a time with Show more", async ({ page }) => {
      const rows = Array.from(
        { length: 7 },
        (_, index) => row(index + 10, { personName: `Person ${index + 10}` }),
      );
      const fixture = await signInsFixture(page, { rows, pageSize: 3 });
      await page.goto("/settings/agent-sign-ins");
      await expect(page.locator("[data-sign-in]")).toHaveCount(3);
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(page.locator("[data-sign-in]")).toHaveCount(6);
      await page.getByRole("button", { name: "Show more" }).click();
      await expect(page.locator("[data-sign-in]")).toHaveCount(7);
      await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(
        0,
      );
      expect(fixture.reads.map((read) => read.cursor)).toEqual([
        null,
        "3",
        "6",
      ]);
    });

    test("with no sign-ins the page says so and points to Machines", async ({ page }) => {
      await signInsFixture(page, { rows: [] });
      await page.goto("/settings/agent-sign-ins");
      await expect(page.getByText("No one is signed in yet")).toBeVisible();
      await expect(page.getByRole("link", { name: "Go to Machines" }))
        .toBeVisible();
      await shot(page, "agent-sign-ins-empty");
    });

    test("an unreadable list says so and Retry reads again", async ({ page }) => {
      const fixture = await signInsFixture(page, { listStatus: 500 });
      await page.goto("/settings/agent-sign-ins");
      await expect(page.getByText("could not load the sign-ins")).toBeVisible();
      await shot(page, "agent-sign-ins-error");
      fixture.listStatus = 200;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.locator("[data-sign-in]")).toHaveCount(4);
    });

    test("someone who is not an administrator is told so and nothing is listed", async ({ page }) => {
      const fixture = await signInsFixture(page, { role: "developer" });
      await page.goto("/settings/agent-sign-ins");
      await expect(page.getByTestId("agent-sign-ins-forbidden")).toContainText(
        "Only administrators",
      );
      await shot(page, "agent-sign-ins-forbidden");
      expect(fixture.reads).toEqual([]);
    });
  });
}
