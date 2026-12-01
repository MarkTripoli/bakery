import { expect, type Page, type Route, test } from "@playwright/test";
import {
  MOCK_ORGANIZATION_ID,
  mockAuthenticatedSession,
} from "./helpers/mock-session.ts";
import { still } from "./helpers/stills.ts";

const ORG = MOCK_ORGANIZATION_ID;
const ADMIN_PRINCIPAL = "00000000-0000-4000-8000-000000000001";
const DEVELOPER_PRINCIPAL = "00000000-0000-4000-8000-0000000000d1";
const VIEWER_PRINCIPAL = "00000000-0000-4000-8000-0000000000e1";
const BOT_PRINCIPAL = "00000000-0000-4000-8000-0000000000b1";
const SECOND_BOT = "00000000-0000-4000-8000-0000000000b9";
const TOK_MINE = "00000000-0000-4000-8000-000000000281";
const TOK_THEIRS = "00000000-0000-4000-8000-000000000282";
const APP_ID = "00000000-0000-4000-8000-0000000000a1";
const REPO_ID = "00000000-0000-4000-8000-0000000000c1";
const M_ADMIN = "00000000-0000-4000-8000-000000000257";
const M_DEV = "00000000-0000-4000-8000-000000000258";
const M_VIEWER = "00000000-0000-4000-8000-000000000259";
const M_BOT = "00000000-0000-4000-8000-000000000260";
const INV_1 = "00000000-0000-4000-8000-000000000267";
const INV_9 = "00000000-0000-4000-8000-000000000275";
const INV_2 = "00000000-0000-4000-8000-000000000268";
const TOK_1 = "00000000-0000-4000-8000-000000000277";
const TOK_2 = "00000000-0000-4000-8000-000000000278";
const BIND_1 = "00000000-0000-4000-8000-000000000287";
const BIND_9 = "00000000-0000-4000-8000-000000000295";
const BIND_2 = "00000000-0000-4000-8000-000000000288";
const CLIENT_1 = "00000000-0000-4000-8000-000000000297";
const STAMP = "2026-10-01T00:00:00.000Z";

type Body = Record<string, unknown>;
type Seen = {
  method: string;
  path: string;
  body: Body | null;
  headers: Record<string, string>;
};

const problem = (status: number, code: string) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({
    type: `https://bakery.example/problems/${code}`,
    title: code,
    detail: code,
    status,
    code,
    retryable: false,
    requestId: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  }),
});
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

type World = {
  role: "admin" | "developer";
  membersStatus: number;
  memberships: Body[];
  invitations: Body[];
  principals: Body[];
  tokens: Body[];
  bindings: Body[];
  /** The caller's connected clients (any organization). */
  clients: Body[];
  lastAdminConflict: boolean;
  inviteConflict: string | null;
  roleConflict: boolean;
  seen: Seen[];
};

function membership(
  id: string,
  principalId: string,
  role: string,
  displayName = "Fixture member",
): Body {
  return {
    id,
    organizationId: ORG,
    principalId,
    displayName,
    role,
    status: "active",
    joinedAt: STAMP,
    createdAt: STAMP,
    updatedAt: STAMP,
    version: 1,
  };
}
function principal(
  id: string,
  displayName: string,
  type = "human",
  createdByPrincipalId: string | null = null,
): Body {
  return {
    id,
    principalType: type,
    createdByPrincipalId,
    displayName,
    disabledAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    version: 1,
  };
}

function personalToken(id: string, principalId: string, name: string): Body {
  return {
    id,
    organizationId: ORG,
    principalId,
    createdByPrincipalId: principalId,
    name,
    prefix: "bk_…a11c",
    scopes: ["bakery:read"],
    expiresAt: "2026-12-01T00:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    version: 1,
  };
}

function fullWorld(): World {
  return {
    role: "admin",
    membersStatus: 200,
    memberships: [
      membership(M_ADMIN, ADMIN_PRINCIPAL, "admin"),
      membership(M_DEV, DEVELOPER_PRINCIPAL, "developer"),
      membership(M_VIEWER, VIEWER_PRINCIPAL, "viewer"),
      membership(M_BOT, BOT_PRINCIPAL, "developer"),
    ],
    invitations: [{
      id: INV_1,
      organizationId: ORG,
      email: "sam@example.test",
      role: "guest",
      status: "pending",
      expiresAt: "2026-10-17T00:00:00.000Z",
      inviterPrincipalId: ADMIN_PRINCIPAL,
      createdAt: STAMP,
    }],
    principals: [
      principal(ADMIN_PRINCIPAL, "Ada Rivera"),
      principal(DEVELOPER_PRINCIPAL, "Jon Okafor"),
      principal(VIEWER_PRINCIPAL, "Priya Nair"),
      principal(BOT_PRINCIPAL, "ci-deployer", "service", ADMIN_PRINCIPAL),
    ],
    tokens: [{
      id: TOK_1,
      organizationId: ORG,
      principalId: BOT_PRINCIPAL,
      createdByPrincipalId: ADMIN_PRINCIPAL,
      name: "deploy",
      prefix: "bk_…9d2f",
      scopes: ["bakery:operate"],
      expiresAt: "2026-12-01T00:00:00.000Z",
      lastUsedAt: null,
      revokedAt: null,
      createdAt: STAMP,
      updatedAt: STAMP,
      version: 1,
    }],
    bindings: [{
      id: BIND_1,
      organizationId: ORG,
      principalId: DEVELOPER_PRINCIPAL,
      roleKey: "developer",
      scopeType: "application",
      scopeId: APP_ID,
      grantedByPrincipalId: ADMIN_PRINCIPAL,
      createdAt: STAMP,
      updatedAt: STAMP,
      version: 1,
    }],
    clients: [{
      id: CLIENT_1,
      clientId: "bakery-cli",
      clientName: "Bakery CLI",
      organizationId: ORG,
      organizationName: "Fixture Org",
      scopes: ["bakery:read"],
      // Midday UTC, so the day reads 1 Oct in every realistic time zone, not
      // only on a host behind UTC.
      authorizedAt: "2026-10-01T12:00:00.000Z",
      lastUsedAt: null,
    }],
    lastAdminConflict: false,
    inviteConflict: null,
    roleConflict: false,
    seen: [],
  };
}

function emptyWorld(): World {
  return {
    ...fullWorld(),
    memberships: [membership(M_ADMIN, ADMIN_PRINCIPAL, "admin")],
    invitations: [],
    principals: [principal(ADMIN_PRINCIPAL, "Ada Rivera")],
    tokens: [],
    bindings: [],
    clients: [],
  };
}

const page_ = (items: unknown[]) => json({ items, nextCursor: null });

async function accessFixture(page: Page, world: World) {
  await mockAuthenticatedSession(page);
  await page.route(
    "**/v1/me/connected-clients",
    (route) => route.fulfill(json({ items: world.clients })),
  );
  const handle = (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = method === "GET" ? null : request.postDataJSON() as Body;
    world.seen.push({
      method,
      path,
      body,
      headers: request.headers(),
    });
    const key = `${method} ${path}`;
    if (key === `GET /v1/organizations/${ORG}/effective-access`) {
      return route.fulfill(json({
        organizationId: ORG,
        role: world.role,
        capabilities: ["task:read"],
      }));
    }
    if (key === `GET /v1/organizations/${ORG}`) {
      return route.fulfill(json({
        id: ORG,
        name: "Acme Bakeries",
        slug: "acme",
        logo: null,
        metadata: {},
        createdAt: STAMP,
        updatedAt: STAMP,
        version: 1,
        defaultLocale: null,
      }));
    }
    if (key === `GET /v1/organizations/${ORG}/memberships`) {
      return world.membersStatus === 200
        ? route.fulfill(page_(world.memberships))
        : route.fulfill(problem(world.membersStatus, "INTERNAL_ERROR"));
    }
    if (
      world.roleConflict &&
      key.startsWith(`PATCH /v1/organizations/${ORG}/memberships/`)
    ) {
      return route.fulfill(problem(409, "STATE_CONFLICT"));
    }
    if (key === `PATCH /v1/organizations/${ORG}/memberships/${M_DEV}`) {
      const row = world.memberships.find((item) => item.id === M_DEV)!;
      Object.assign(row, body, { version: Number(row.version) + 1 });
      return route.fulfill(json(row));
    }
    if (key.startsWith(`DELETE /v1/organizations/${ORG}/memberships/`)) {
      if (world.lastAdminConflict) {
        return route.fulfill(problem(409, "STATE_CONFLICT"));
      }
      const id = path.split("/").pop();
      world.memberships = world.memberships.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (key === `GET /v1/organizations/${ORG}/invitations`) {
      return route.fulfill(page_(world.invitations));
    }
    if (key === `POST /v1/organizations/${ORG}/invitations`) {
      if (world.inviteConflict !== null) {
        const refusal = problem(409, "STATE_CONFLICT");
        return route.fulfill({
          ...refusal,
          body: JSON.stringify({
            ...JSON.parse(refusal.body),
            reason: world.inviteConflict,
          }),
        });
      }
      const created = {
        id: world.invitations.length === 1 ? INV_2 : INV_9,
        organizationId: ORG,
        email: body!.email,
        role: body!.role,
        status: "pending",
        expiresAt: "2026-10-20T00:00:00.000Z",
        inviterPrincipalId: ADMIN_PRINCIPAL,
        createdAt: STAMP,
      };
      world.invitations.push(created);
      return route.fulfill(json(created, 201));
    }
    if (key.startsWith(`DELETE /v1/organizations/${ORG}/invitations/`)) {
      const id = path.split("/").pop();
      world.invitations = world.invitations.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (key === "GET /v1/principals") {
      return route.fulfill(page_(world.principals));
    }
    if (key === "POST /v1/principals") {
      const created = principal(
        `00000000-0000-4000-8000-0000000000f${world.principals.length}`,
        String(body!.displayName),
        "service",
      );
      world.principals.push(created);
      world.memberships.push(
        membership(
          String(created.id).replace("-0000000000f", "-0000000001f"),
          String(created.id),
          String(body!.role),
        ),
      );
      return route.fulfill(json(created, 201));
    }
    if (key === "GET /v1/access-tokens") {
      return route.fulfill(page_(world.tokens));
    }
    if (key === "POST /v1/access-tokens") {
      const created = {
        id: TOK_2,
        organizationId: ORG,
        principalId: body!.principalId ?? ADMIN_PRINCIPAL,
        createdByPrincipalId: ADMIN_PRINCIPAL,
        name: body!.name,
        prefix: "bk_…e07a",
        scopes: body!.scopes,
        expiresAt: body!.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
        createdAt: STAMP,
        updatedAt: STAMP,
        version: 1,
      };
      world.tokens.push(created);
      return route.fulfill(
        json({ ...created, secret: "bk_live_4c81SECRET_e07a" }, 201),
      );
    }
    if (method === "DELETE" && path.startsWith("/v1/access-tokens/")) {
      const id = path.split("/").pop();
      const row = world.tokens.find((item) => item.id === id)!;
      row.revokedAt = STAMP;
      return route.fulfill({ status: 204 });
    }
    if (key === "GET /v1/access-bindings") {
      return route.fulfill(page_(world.bindings));
    }
    if (key === "POST /v1/access-bindings") {
      const created = {
        id: world.bindings.length === 1 ? BIND_2 : BIND_9,
        organizationId: ORG,
        principalId: body!.principalId,
        roleKey: body!.roleKey,
        scopeType: body!.scopeType,
        scopeId: body!.scopeId,
        grantedByPrincipalId: ADMIN_PRINCIPAL,
        createdAt: STAMP,
        updatedAt: STAMP,
        version: 1,
      };
      world.bindings.push(created);
      return route.fulfill(json(created, 201));
    }
    if (method === "DELETE" && path.startsWith("/v1/access-bindings/")) {
      const id = path.split("/").pop();
      world.bindings = world.bindings.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (key === "GET /v1/applications") {
      return route.fulfill(page_([{
        id: APP_ID,
        slug: "storefront",
        name: "storefront",
        description: "",
        archivedAt: null,
        createdAt: STAMP,
        updatedAt: STAMP,
        version: 1,
      }]));
    }
    if (key === "GET /v1/repositories") {
      return route.fulfill(page_([{
        id: REPO_ID,
        applicationId: APP_ID,
        slug: null,
        integrationConnectionId: "00000000-0000-4000-8000-0000000000e9",
        providerRepoId: "1",
        owner: "acme",
        name: "oven-api",
        defaultBranch: "main",
        activeProfileId: null,
        archivedAt: null,
        createdAt: STAMP,
        updatedAt: STAMP,
        version: 1,
      }]));
    }
    return route.fallback();
  };
  for (
    const pattern of [
      `**/v1/organizations/${ORG}`,
      `**/v1/organizations/${ORG}/**`,
      "**/v1/principals",
      "**/v1/principals?**",
      "**/v1/access-tokens**",
      "**/v1/access-bindings**",
      "**/v1/applications**",
      "**/v1/repositories**",
    ]
  ) await page.route(pattern, handle);
}

const sent = (world: World, method: string, path: string) =>
  world.seen.filter((item) => item.method === method && item.path === path);

for (
  const viewport of [
    { name: "desktop", width: 1280, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]
) {
  test.describe(`organization access (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("lists members with scoped roles, invitations, service accounts, tokens and clients", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await expect(page.locator("main h1")).toHaveText("Members");
      await expect(page.getByTestId("org-access-members")).toContainText(
        "Ada Rivera",
      );
      if (viewport.name === "desktop") {
        await expect(
          page.getByRole("heading", { name: /Members · 3 people/ }),
        ).toBeVisible();
      } else {
        // A phone moves the counts into the page summary. The section heading
        // is level 2: the page title is Members too, now that Invitations is
        // a tab of its own (issue 233, owner-directed split).
        await expect(
          page.getByRole("heading", {
            name: "Members",
            exact: true,
            level: 2,
          }),
        )
          .toBeVisible();
        await expect(page.getByText("3 people", { exact: true }))
          .toBeVisible();
        // The pending count lives on the Invitations tab, which is the
        // control it is (issue 233, owner-directed split).
        await expect(page.getByRole("tab", { name: "Invitations (1)" }))
          .toBeVisible();
      }
      // Column names explain the cells on a wide screen; a phone reads each
      // row as its own labelled block, so the header row is not shown there
      // (issue 233, fix 3).
      const memberColumns = page.getByTestId("org-access-members-columns");
      if (viewport.name === "desktop") {
        await expect(memberColumns).toBeVisible();
        await expect(memberColumns).toContainText("Applies to");
      } else {
        await expect(memberColumns).toBeHidden();
      }
      // A header and its cells share one grid even when a row has a single
      // value, so a cell starts under its header in every table (issue 233,
      // design round 3).
      if (viewport.name === "desktop") {
        const clientsHeader = page.getByTestId("org-access-clients-columns");
        const clientsCell = page.getByTestId(`org-access-client-${CLIENT_1}`);
        const headerBox = await clientsHeader.getByText("Authorized")
          .boundingBox();
        const cellBox = await clientsCell
          .getByText("1 Oct 2026", { exact: true })
          .boundingBox();
        expect(headerBox).not.toBeNull();
        expect(cellBox).not.toBeNull();
        expect(Math.abs((headerBox?.x ?? 0) - (cellBox?.x ?? 0)))
          .toBeLessThanOrEqual(1);
      }
      // A neutral row action keeps the secondary button it is; only a
      // destructive one paints red label and border (issue 233, round 4).
      const borderOf = async (testId: string) =>
        await page.getByTestId(testId).evaluate((node) => {
          const style = globalThis.getComputedStyle(node);
          return {
            border: style.borderTopColor,
            label: style.color,
          };
        });
      const editBorder = await borderOf(`org-access-edit-${M_VIEWER}`);
      // The destructive comparison lives on the service accounts page, where
      // the token rows are now (issue 233, split).
      await page.goto("/settings/organization/service-accounts");
      const revokeBorder = await borderOf(`org-access-revoke-${TOK_1}`);
      expect(editBorder.border).not.toBe(revokeBorder.border);
      expect(editBorder.label).not.toBe(revokeBorder.label);
      await page.goto("/settings/organization/access");
      // A person has ONE row however many roles they hold: the scoped role
      // sits inside the member's row beside the organization one, named by
      // its resource, rather than in a nameless duplicate (issue 233, fix 2).
      const jon = page.getByTestId(`org-access-member-${M_DEV}`);
      await expect(jon).toContainText("Organization · Developer");
      await expect(jon).toContainText("Application · Developer");
      await expect(jon).toContainText("storefront");
      await expect(page.getByTestId("org-access-members"))
        .not.toContainText("No organization role");
      // Invitations are their own tab, with the count on the tab
      // (issue 233, owner-directed split).
      await expect(page.getByRole("tab", { name: "Invitations (1)" }))
        .toBeVisible();
      await page.getByRole("tab", { name: "Invitations (1)" }).click();
      await expect(page.getByTestId(`org-access-invitation-${INV_1}`))
        .toContainText("sam@example.test");
      await expect(page.getByTestId(`org-access-invitation-${INV_1}`))
        .toContainText("Organization · Guest");
      await page.getByRole("tab", { name: "Members", exact: true }).click();
      // Service accounts and tokens are their own page (issue 233,
      // owner-directed split).
      await page.goto("/settings/organization/service-accounts");
      await expect(page.locator("main h1"))
        .toHaveText("Service accounts & tokens");
      await expect(page.getByTestId("org-access-account-" + BOT_PRINCIPAL))
        .toContainText("ci-deployer");
      await expect(page.getByTestId(`org-access-token-${TOK_1}`))
        .toContainText("ending 9d2f");
      await expect(
        page.getByTestId(`org-access-token-${TOK_1}`).getByText("ending 9d2f")
          .filter({ visible: true }).first(),
      ).toBeVisible();
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-clients"))
        .toContainText("Bakery CLI");
      // The page never scrolls sideways, on a phone least of all.
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - globalThis.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("an organization with only you keeps every section and its own empty line", async ({ page }) => {
      const world = emptyWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");

      // No page-wide card: the Members section lists the one person in it.
      await expect(page.getByTestId("org-access-members"))
        .toContainText("Ada Rivera");
      await expect(page.getByTestId("org-access-members"))
        .not.toContainText("Only you are in this organization");

      // Each other section keeps its heading and says what will appear, with
      // the one action that fills it (issue 233, fix 10). Invitations are a
      // tab of their own now.
      await page.getByRole("tab", { name: "Invitations", exact: true }).click();
      await expect(page.getByTestId("org-access-invitations"))
        .toContainText("No pending invitations");
      await page.getByRole("tab", { name: "Members", exact: true }).click();
      // The empty line keeps its sentence; the action already on screen is the
      // action, so no second button repeats it (issue 233, round 2).
      await expect(page.getByTestId("org-access-invite-empty")).toHaveCount(0);
      // Service accounts and tokens moved to their own page (issue 233,
      // owner-directed split).
      await page.goto("/settings/organization/service-accounts");
      await expect(page.getByTestId("org-access-accounts"))
        .toContainText("No service accounts yet");
      await expect(page.getByTestId("org-access-new-account-empty"))
        .toHaveCount(0);
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-clients"))
        .toContainText("No connected clients");
      await expect(page.getByTestId("org-access-clients"))
        .toContainText("Apps appear here after a member signs in");

      // One primary on the page: the header's Invite member, on a phone too.
      await expect(page.getByTestId("org-access-invite")).toBeVisible();

      // The section's own action creates the first service account.
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId("org-access-new-account").click();
      const form = page.getByTestId("org-access-account-form");
      await form.getByLabel("Name").fill("release-bot");
      await form.getByRole("button", { name: "Create service account" })
        .click();
      await expect(page.getByTestId("org-access-accounts")).toContainText(
        "release-bot",
      );
      expect(
        world.seen.some((entry) =>
          entry.method === "POST" && entry.path === "/v1/principals"
        ),
      ).toBe(true);
    });

    test("a connected client alone keeps the sections, so it can be revoked", async ({ page }) => {
      const world = { ...emptyWorld(), clients: fullWorld().clients };
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-clients")).toContainText(
        "Bakery CLI",
      );
      await expect(page.getByTestId("org-access-members"))
        .toContainText("Ada Rivera");
    });

    test("connected clients load on their own while the members show", async ({ page }) => {
      const world = { ...emptyWorld(), clients: fullWorld().clients };
      await accessFixture(page, world);
      // Registered last, so it takes the client read before the fixture does.
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route("**/v1/me/connected-clients", async (route) => {
        await held;
        await route.fulfill(json({ items: world.clients }));
      });
      await page.goto("/settings/organization/access");
      // Every other admin read has answered; only the client read is held.
      await expect.poll(() =>
        [
          `/v1/organizations/${ORG}/memberships`,
          `/v1/organizations/${ORG}/invitations`,
          "/v1/principals",
          "/v1/access-tokens",
          "/v1/access-bindings",
        ].every((path) => sent(world, "GET", path).length > 0)
      ).toBe(true);
      await expect(page.getByTestId("org-access-clients-loading"))
        .toBeVisible();
      await expect(page.getByTestId("org-access-members"))
        .toContainText("Ada Rivera");
      await expect(page.getByTestId("org-access-loading")).toHaveCount(0);
      await still(page, "org-access-clients-loading");
      release();
      await expect(page.getByTestId("org-access-clients")).toContainText(
        "Bakery CLI",
      );
      await expect(page.getByTestId("org-access-clients-loading")).toHaveCount(
        0,
      );
    });

    test("the members wait on their own while the connected clients show", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(
        `**/v1/organizations/${ORG}/memberships*`,
        async (route) => {
          await held;
          await route.fallback();
        },
      );
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-members-loading"))
        .toBeVisible();
      await expect(page.getByTestId("org-access-clients")).toContainText(
        "Bakery CLI",
      );
      await expect(page.getByTestId("org-access-loading")).toHaveCount(0);
      release();
      await expect(page.getByTestId("org-access-members"))
        .toContainText("Ada Rivera");
      await expect(page.getByTestId("org-access-members-loading")).toHaveCount(
        0,
      );
    });

    test("a non-admin gets a notice and no admin data is read", async ({ page }) => {
      const world = fullWorld();
      world.role = "developer";
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-forbidden")).toBeVisible();
      await expect(page.getByTestId("org-access-members")).toHaveCount(0);
      expect(sent(world, "GET", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(0);
      // A member does read their own service accounts and tokens now: the
      // page is theirs (issue 233, owner-directed split). What stays Admin
      // only is the member directory, invitations and scoped bindings.
      expect(sent(world, "GET", `/v1/organizations/${ORG}/memberships`))
        .toHaveLength(0);
    });

    test("a failed read shows an error and retry recovers", async ({ page }) => {
      const world = fullWorld();
      world.membersStatus = 500;
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-error")).toBeVisible();
      await expect(page.getByTestId("org-access-members")).toHaveCount(0);
      world.membersStatus = 200;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByTestId("org-access-members")).toContainText(
        "Ada Rivera",
      );
      await expect(page.getByTestId("org-access-error")).toHaveCount(0);
    });

    test("inviting a guest adds a pending invitation and cancelling removes it", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      await page.getByLabel("Email address").fill("guest@example.test");
      await page.getByLabel("Organization role").selectOption("guest");
      await page.getByTestId("org-access-invite-send").click();
      // The new invitation is on the Invitations tab.
      await page.getByRole("tab", { name: /Invitations/ }).click();
      await expect(page.getByTestId(`org-access-invitation-${INV_2}`))
        .toContainText("guest@example.test");
      const posted = sent(
        world,
        "POST",
        `/v1/organizations/${ORG}/invitations`,
      );
      expect(posted).toHaveLength(1);
      expect(posted[0].body).toEqual({
        email: "guest@example.test",
        role: "guest",
      });
      expect(posted[0].headers["idempotency-key"]).toBeTruthy();

      await page.getByTestId(`org-access-cancel-${INV_2}`).click();
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId(`org-access-invitation-${INV_2}`))
        .toHaveCount(0);
      await expect(page.getByTestId(`org-access-invitation-${INV_1}`))
        .toBeVisible();
    });

    test("Invite member on the Invitations tab opens the form above the list and sends", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access/invitations");
      await page.getByTestId("org-access-invite").click();
      const form = page.getByTestId("org-access-invite-form");
      await expect(form).toBeVisible();
      await expect(page.getByLabel("Email address")).toBeFocused();
      const formBox = await form.boundingBox();
      const listBox = await page.getByTestId("org-access-invitations")
        .boundingBox();
      expect(formBox!.y).toBeLessThan(listBox!.y);
      await page.getByLabel("Email address").fill("guest@example.test");
      await page.getByLabel("Organization role").selectOption("guest");
      await page.getByTestId("org-access-invite-send").click();
      await expect(page.getByTestId(`org-access-invitation-${INV_2}`))
        .toContainText("guest@example.test");
      await expect(form).toHaveCount(0);
      expect(sent(world, "POST", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(1);
    });

    test("the open invite form leaves space before the invitation list", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access/invitations");
      await page.getByTestId("org-access-invite").click();
      const form = await page.getByTestId("org-access-invite-form")
        .boundingBox();
      const columns = page.getByTestId("org-access-invitations-columns");
      const next = (await columns.isVisible())
        ? columns
        : page.getByTestId(`org-access-invitation-${INV_1}`);
      const head = await next.boundingBox();
      expect(head!.y - (form!.y + form!.height)).toBeGreaterThanOrEqual(16);
    });

    test("the invite form spaces Email, Role and Send apart", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access/invitations");
      await page.getByTestId("org-access-invite").click();
      const email = await page.getByLabel("Email address").boundingBox();
      const roleLabel = await page.getByTestId("org-access-invite-form")
        .locator("label", { hasText: "Organization role" }).boundingBox();
      const role = await page.getByLabel("Organization role").boundingBox();
      const send = await page.getByTestId("org-access-invite-send")
        .boundingBox();
      expect(roleLabel!.y - (email!.y + email!.height)).toBeGreaterThanOrEqual(
        16,
      );
      expect(send!.y - (role!.y + role!.height)).toBeGreaterThanOrEqual(24);
    });

    test("an open invite form follows the tab and keeps its text", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      await expect(page.getByLabel("Email address")).toBeFocused();
      await page.getByLabel("Email address").fill("draft@example.test");
      await page.getByRole("tab", { name: /Invitations/ }).click();
      await expect(page.getByTestId("org-access-invite-form")).toBeVisible();
      await expect(page.getByLabel("Email address"))
        .toHaveValue("draft@example.test");
      await page.getByRole("tab", { name: "Members", exact: true }).click();
      await expect(page.getByLabel("Email address"))
        .toHaveValue("draft@example.test");
    });

    test("a service account token is shown once, then revoked", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      // Tokens live on the service accounts page (issue 233, split).
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId("org-access-new-token-action").click();
      await page.getByLabel("Token name").fill("release");
      await page.getByLabel("Scope").selectOption("bakery:read");
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-secret")).toHaveText(
        "bk_live_4c81SECRET_e07a",
      );
      // A touch screen always shows the dismiss, so it must not cover the
      // one-time value.
      const callout = page.getByTestId("org-access-new-token");
      if (await page.evaluate(() => matchMedia("(hover: none)").matches)) {
        const value = await callout.locator("code").boundingBox();
        const dismiss = await callout.getByRole("button", { name: /dismiss/i })
          .boundingBox();
        expect(value).not.toBeNull();
        expect(dismiss).not.toBeNull();
        const overlaps = value!.x < dismiss!.x + dismiss!.width &&
          dismiss!.x < value!.x + value!.width &&
          value!.y < dismiss!.y + dismiss!.height &&
          dismiss!.y < value!.y + value!.height;
        expect(overlaps).toBe(false);
      }
      const posted = sent(world, "POST", "/v1/access-tokens")[0];
      expect(posted.body).toMatchObject({
        principalId: BOT_PRINCIPAL,
        name: "release",
        scopes: ["bakery:read"],
      });
      // The secret is gone once dismissed and never comes back from the list.
      await page.getByTestId("org-access-new-token").getByRole("button", {
        name: /dismiss/i,
      }).click();
      await expect(page.getByTestId("org-access-token-secret")).toHaveCount(0);
      await page.reload();
      await expect(page.getByText("bk_live_4c81SECRET_e07a")).toHaveCount(0);
      await expect(page.getByTestId(`org-access-token-${TOK_2}`)).toBeVisible();

      await page.getByTestId(`org-access-revoke-${TOK_1}`).click();
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId(`org-access-token-${TOK_1}`)).toHaveCount(
        0,
      );
      const revoke = sent(world, "DELETE", `/v1/access-tokens/${TOK_1}`)[0];
      expect(revoke.headers["if-match"]).toBe('"v1"');
    });

    test("a personal token form has no service account box", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId("org-access-new-personal-token").click();
      const sectionOf = (testId: string) =>
        page.locator("section").filter({ has: page.getByTestId(testId) });
      const form = sectionOf("org-access-personal-tokens").getByTestId(
        "org-access-token-form",
      );
      await expect(form).toBeVisible();
      await expect(
        sectionOf("org-access-accounts").getByTestId("org-access-token-form"),
      ).toHaveCount(0);
      await expect(form.getByLabel("Service account")).toHaveCount(0);
      await form.getByLabel("Token name").fill("laptop");
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-secret")).toBeVisible();
      const posted = sent(world, "POST", "/v1/access-tokens")[0];
      expect(posted.body).not.toHaveProperty("principalId");
    });

    test("a new token form takes focus, and Cancel closes it and returns focus to its button", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/service-accounts");
      const form = page.getByTestId("org-access-token-form");
      const personal = page.getByTestId("org-access-new-personal-token");
      await personal.click();
      await expect(form.getByLabel("Token name")).toBeFocused();
      await still(page, "personal-token-form");
      await form.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(form).toHaveCount(0);
      await expect(personal).toBeFocused();
      const service = page.getByTestId("org-access-new-token-action");
      await service.click();
      await expect(form.getByLabel("Service account")).toBeFocused();
      await form.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(form).toHaveCount(0);
      await expect(service).toBeFocused();
    });

    test("New token after a personal token starts reset", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId("org-access-new-personal-token").click();
      const form = page.getByTestId("org-access-token-form");
      await form.getByLabel("Token name").fill("laptop");
      await page.getByTestId("org-access-new-token-action").click();
      await expect(form).toBeVisible();
      await expect(form.getByLabel("Service account")).toHaveValue(
        BOT_PRINCIPAL,
      );
      await expect(form.getByLabel("Token name")).toHaveValue("");
    });

    test("a token is created for the service account the form shows", async ({ page }) => {
      const world = fullWorld();
      world.principals.push(
        principal(SECOND_BOT, "nightly-runner", "service", ADMIN_PRINCIPAL),
      );
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId("org-access-new-personal-token").click();
      await page.getByTestId("org-access-new-token-action").click();
      const form = page.getByTestId("org-access-token-form");
      const account = form.getByLabel("Service account");
      const shown = await account.inputValue();
      expect(shown).toBe(BOT_PRINCIPAL);
      await form.getByLabel("Token name").fill("release");
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-secret")).toBeVisible();
      await page.getByTestId("org-access-new-token").getByRole("button", {
        name: /dismiss/i,
      }).click();
      await page.getByTestId("org-access-new-token-action").click();
      await account.selectOption(SECOND_BOT);
      await form.getByLabel("Token name").fill("nightly");
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-secret")).toBeVisible();
      const posts = sent(world, "POST", "/v1/access-tokens");
      expect(
        posts.map((item) =>
          (item.body as { principalId?: string }).principalId
        ),
      )
        .toEqual([BOT_PRINCIPAL, SECOND_BOT]);
    });

    test("an Admin sees everyone's personal tokens with their owner", async ({ page }) => {
      const world = fullWorld();
      world.tokens.push(
        personalToken(TOK_MINE, ADMIN_PRINCIPAL, "laptop"),
        personalToken(TOK_THEIRS, DEVELOPER_PRINCIPAL, "jon-cli"),
      );
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await expect(
        page.getByRole("heading", { name: "Personal tokens", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Your personal tokens" }),
      ).toHaveCount(0);
      await expect(page.getByTestId(`org-access-personal-token-${TOK_MINE}`))
        .toContainText("You");
      const theirs = page.getByTestId(
        `org-access-personal-token-${TOK_THEIRS}`,
      );
      await expect(theirs).toContainText("Jon Okafor");
      await page.getByTestId(`org-access-revoke-personal-${TOK_THEIRS}`)
        .click();
      const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await expect(dialog).toContainText("Revoke Jon Okafor's token jon-cli?");
      await expect(dialog).toContainText(
        "Scripts using it stop working at once.",
      );
    });

    test("a member sees only their own personal tokens under their own heading", async ({ page }) => {
      const world = fullWorld();
      world.role = "developer";
      world.tokens.push(personalToken(TOK_MINE, ADMIN_PRINCIPAL, "laptop"));
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await expect(
        page.getByRole("heading", { name: "Your personal tokens" }),
      ).toBeVisible();
      await expect(page.getByTestId(`org-access-personal-token-${TOK_MINE}`))
        .toContainText("laptop");
      await expect(page.getByTestId(`org-access-personal-token-${TOK_MINE}`))
        .not.toContainText("You");
      await expect(
        page.getByTestId("org-access-personal-tokens-columns").locator(
          ":scope > div",
        ),
      ).toHaveText(["Token", "Expires", "", ""]);
      await expect(
        page.getByTestId("org-access-accounts-columns").locator(":scope > div"),
      ).toHaveText(["Account", "Role", "Token", ""]);
    });

    test("changing a role and adding then removing a scoped role sends the right requests", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-edit-${M_DEV}`).click();
      const dialog = page.getByTestId("org-access-edit-dialog");
      await dialog.getByLabel("Organization role").selectOption("viewer");
      await dialog.getByTestId("org-access-role-save").click();
      await expect(page.getByTestId(`org-access-member-${M_DEV}`))
        .toContainText(
          "Organization · Viewer",
        );
      const patch = sent(
        world,
        "PATCH",
        `/v1/organizations/${ORG}/memberships/${M_DEV}`,
      )[0];
      expect(patch.body).toEqual({ role: "viewer" });
      expect(patch.headers["if-match"]).toBe('"v1"');

      await page.getByTestId(`org-access-edit-${M_VIEWER}`).click();
      await dialog.getByLabel("Kind of scope").selectOption(
        "repository",
      );
      await dialog.getByLabel("Application or repository").selectOption(
        REPO_ID,
      );
      await dialog.getByTestId("org-access-binding-add").click();
      // The new scoped role joins the person's own row, naming its resource
      // (issue 233, fix 2).
      const viewer = page.getByTestId(`org-access-member-${M_VIEWER}`);
      await expect(viewer).toContainText("Repository · Viewer");
      await expect(viewer).toContainText("oven-api");
      expect(sent(world, "POST", "/v1/access-bindings")[0].body).toEqual({
        principalId: VIEWER_PRINCIPAL,
        roleKey: "viewer",
        scopeType: "repository",
        scopeId: REPO_ID,
      });
      // A scoped role is removed from the person's edit dialog, which is the
      // row's one action; the row itself never carries a second control
      // (issue 233, fix 5).
      await dialog.getByRole("button", { name: "Remove acme/oven-api" })
        .click();
      await page.getByTestId("org-access-confirm-action").click();
      // The dialog stays open so the person can keep editing; what this test
      // pins is that the right request went out.
      await expect(page.getByTestId(`org-access-member-${M_VIEWER}`))
        .not.toContainText("oven-api");
      expect(
        sent(world, "DELETE", `/v1/access-bindings/${BIND_2}`)[0]
          .headers["if-match"],
      ).toBe('"v1"');
    });

    for (
      const [reason, message] of [
        [
          "already_invited",
          "sam@example.test already has an invitation. It's under Invitations.",
        ],
        ["already_member", "sam@example.test is already a member."],
      ] as const
    ) {
      test(`an address refused as ${reason} gets a field error that keeps the address and focus`, async ({ page }) => {
        const world = fullWorld();
        await accessFixture(page, world);
        await page.goto("/settings/organization/access");
        await page.getByTestId("org-access-invite").click();
        await page.getByLabel("Email address").fill("first@example.test");
        await page.getByTestId("org-access-invite-send").click();
        await expect(page.getByTestId("org-access-notice")).toContainText(
          "Invitation sent.",
        );
        world.inviteConflict = reason;
        await page.getByTestId("org-access-invite").click();
        await page.getByLabel("Email address").fill("sam@example.test");
        await page.getByTestId("org-access-invite-send").click();
        const form = page.getByTestId("org-access-invite-form");
        await expect(form).toContainText(message);
        await expect(page.getByLabel("Email address")).toBeFocused();
        await expect(page.getByLabel("Email address")).toHaveValue(
          "sam@example.test",
        );
        await expect(page.getByTestId("org-access-notice")).toHaveCount(0);
        await expect(page.getByText("Invitation sent.")).toHaveCount(0);
        await page.mouse.move(700, 700);
        await still(page, `invite-${reason}`);
      });
    }

    test("an invitation email over 254 characters is refused before anything is sent", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      await page.getByLabel("Email address").fill(
        `${"a".repeat(250)}@example.test`,
      );
      await page.getByTestId("org-access-invite-send").click();
      await expect(page.getByTestId("org-access-invite-form")).toContainText(
        "An email address can be at most 254 characters.",
      );
      expect(sent(world, "POST", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(0);
    });

    test("an invitation's cancel button is named Cancel invitation and described by its email", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/access");
      await page.getByRole("tab", { name: /Invitations/ }).click();
      const cancel = page.getByTestId(`org-access-cancel-${INV_1}`);
      await expect(cancel).toHaveAccessibleName("Cancel invitation");
      await expect(cancel).toHaveAccessibleDescription("sam@example.test");
    });

    test("making the only admin something else is a field error and the dialog stays open", async ({ page }) => {
      const world = fullWorld();
      world.roleConflict = true;
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-edit-${M_ADMIN}`).click();
      const dialog = page.getByTestId("org-access-edit-dialog");
      await dialog.getByLabel("Organization role").selectOption("viewer");
      await dialog.getByTestId("org-access-role-save").click();
      await expect(dialog).toContainText(
        /is the only admin\. Make someone else an admin first\./,
      );
      await expect(dialog.getByLabel("Organization role")).toHaveValue(
        "viewer",
      );
      await expect(dialog.getByTestId("org-access-notice")).toHaveCount(0);
      await page.mouse.move(700, 700);
      await still(page, "role-only-admin");
    });

    test("removing the last admin is refused and nothing changes", async ({ page }) => {
      const world = fullWorld();
      world.lastAdminConflict = true;
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-edit-${M_ADMIN}`).click();
      await page.getByTestId("org-access-member-remove").click();
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId("org-access-notice")).toContainText(
        "without an admin",
      );
      await expect(
        page.getByTestId("org-access-edit-dialog").getByTestId(
          "org-access-notice",
        ),
      ).toContainText("without an admin");
      await expect(page.getByTestId(`org-access-member-${M_ADMIN}`))
        .toBeVisible();
    });
  });
}

// Evidence capture for PR 534. Not a gate: it writes stills of the screens this
// change builds, run by hand when the PR needs viewable proof at its head.
const shotDir = process.env.BAKERY_EVIDENCE_DIR;
if (shotDir !== undefined) {
  test.describe("organization access evidence", () => {
    for (
      const shape of [
        { name: "desktop", width: 1440, height: 900 },
        { name: "phone", width: 390, height: 844 },
      ]
    ) {
      test(`stills (${shape.name})`, async ({ page }) => {
        await page.setViewportSize(shape);
        const world = fullWorld();
        await accessFixture(page, world);
        for (
          const screen of [
            { name: "members", path: "/settings/organization/access" },
            {
              name: "invitations",
              path: "/settings/organization/access/invitations",
            },
            {
              name: "service-accounts",
              path: "/settings/organization/service-accounts",
            },
          ]
        ) {
          await page.goto(screen.path);
          await page.waitForTimeout(900);
          await page.screenshot({
            path: `${shotDir}/${screen.name}-${shape.name}-light.png`,
            fullPage: true,
          });
        }
      });
    }
  });
}
