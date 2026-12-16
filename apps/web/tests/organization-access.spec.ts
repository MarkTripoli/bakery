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
const GUEST_PRINCIPAL = "00000000-0000-4000-8000-0000000000a2";
const M_GUEST = "00000000-0000-4000-8000-000000000261";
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

async function openAppsAndRepositories(
  page: Page,
  viewport: string,
  name: string,
) {
  if (viewport === "desktop") {
    await page.getByRole("button", {
      name: `Apps and repositories for ${name}`,
    }).click();
    return;
  }
  await page.getByRole("button", { name: new RegExp(`More.*${name}`) })
    .click();
  await page.getByRole("dialog", { name: /More actions/ }).getByRole(
    "button",
    { name: "Apps and repositories…", exact: true },
  ).click();
}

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
    if (key === `PATCH /v1/organizations/${ORG}/memberships/${M_ADMIN}`) {
      const row = world.memberships.find((item) => item.id === M_ADMIN)!;
      Object.assign(row, body, { version: Number(row.version) + 1 });
      world.role = "developer";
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

    test("lists people with their role, scope and connected apps", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/access");
      await expect(page.locator("main h1")).toHaveText("People");
      const members = page.getByTestId("org-access-members");
      await expect(members).toContainText("Ada Rivera");
      await expect(members).toContainText("Jon Okafor");
      await expect(members).toContainText("Priya Nair");
      await expect(members).not.toContainText("ci-deployer");
      await expect(members).not.toContainText("@example.test");
      await expect(page.getByTestId(`org-access-member-${M_ADMIN}`))
        .toContainText("You");
      const jon = page.getByTestId(`org-access-member-${M_DEV}`);
      await expect(jon).toContainText("All applications");
      await expect(jon).toContainText("Application · Developer · storefront");
      await expect(page.getByTestId(`org-access-role-${M_DEV}`))
        .toHaveValue("developer");
      const columns = page.getByRole("columnheader");
      if (viewport.name === "desktop") {
        await expect(columns.filter({ hasText: "Applies to" })).toBeVisible();
      } else {
        await expect(columns).toHaveCount(0);
      }
      await expect(page.getByRole("tab", { name: "Invitations (1)" }))
        .toBeVisible();
      const clients = page.getByTestId("org-access-clients");
      await expect(clients).toContainText("Your connected apps");
      await expect(clients).toContainText(
        "Apps you allowed to act as you. Only you see this list.",
      );
      await expect(clients).toContainText("Bakery CLI");
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - globalThis.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("a long member name never squeezes the avatar", async ({ page }) => {
      const long =
        "Mitglied Nummer 1 mit einem besonders langen Namen für die Personenliste der Organisation";
      const world = fullWorld();
      world.memberships = world.memberships.map((item) =>
        item.principalId === DEVELOPER_PRINCIPAL
          ? { ...item, displayName: long }
          : item
      );
      world.principals = world.principals.map((item) =>
        item.id === DEVELOPER_PRINCIPAL ? { ...item, displayName: long } : item
      );
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      const avatar = (id: string) =>
        page.getByTestId(`org-access-member-${id}`).locator(
          '[data-slot="avatar"]',
        )
          .first();
      await expect(avatar(M_DEV)).toBeVisible();
      const longBox = await avatar(M_DEV).boundingBox();
      const shortBox = await avatar(M_VIEWER).boundingBox();
      expect(longBox?.width).toBe(shortBox?.width);
      expect(longBox?.height).toBe(shortBox?.height);
      const initialsWrap = await avatar(M_DEV).evaluate((element) =>
        element.scrollHeight > element.clientHeight + 1
      );
      expect(initialsWrap).toBe(false);
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - globalThis.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await still(page, `people-long-name-${viewport.name}`);
    });

    test("the Invitations tab lists who was invited, by whom, with the role", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/access");
      await page.getByRole("tab", { name: "Invitations (1)" }).click();
      const row = page.getByTestId(`org-access-invitation-${INV_1}`);
      await expect(row).toContainText("sam@example.test");
      await expect(row).toContainText("Organization · Guest");
      await expect(row).toContainText("Ada Rivera");
      await page.getByRole("tab", { name: "Members", exact: true }).click();
      await expect(page.getByTestId("org-access-members")).toContainText(
        "Ada Rivera",
      );
    });

    test("a guest with nothing yet says so", async ({ page }) => {
      const world = fullWorld();
      world.memberships.push(
        membership(M_GUEST, GUEST_PRINCIPAL, "guest"),
      );
      world.principals.push(principal(GUEST_PRINCIPAL, "Guest Person"));
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      const row = page.getByTestId(`org-access-member-${M_GUEST}`);
      await expect(row).toContainText("Nothing yet");
      await expect(row).not.toContainText("All applications");
    });

    test("an organization with only you keeps every section and its own empty line", async ({ page }) => {
      const world = emptyWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await expect(page.getByTestId("org-access-members"))
        .toContainText("Ada Rivera");
      await expect(page.getByTestId("org-access-clients"))
        .toContainText("No connected apps");
      await expect(page.getByTestId("org-access-clients"))
        .toContainText("Apps appear here after you sign in");
      await page.getByRole("tab", { name: "Invitations", exact: true }).click();
      await expect(page.getByTestId("org-access-invitations"))
        .toContainText("No pending invitations");
      await expect(page.getByTestId("org-access-invite")).toBeVisible();
      await page.goto("/settings/organization/service-accounts");
      await expect(page.getByTestId("org-access-accounts"))
        .toContainText("No service accounts yet");
      await expect(page.getByTestId("org-access-new-account-empty"))
        .toHaveCount(0);
      await page.getByTestId("org-access-new-account").click();
      const dialog = page.getByTestId("org-access-account-dialog");
      await dialog.getByRole("button", { name: "Create service account" })
        .click();
      await expect(dialog).toContainText(
        "Enter a name for the service account.",
      );
      await dialog.getByLabel("Name").fill("release-bot");
      await dialog.getByRole("button", { name: "Create service account" })
        .click();
      await expect(dialog).toBeHidden();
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

    test("a Viewer refused the service accounts reads sees Admins only, with no Try again", async ({ page }) => {
      const world = fullWorld();
      world.role = "viewer";
      await accessFixture(page, world);
      for (const pattern of ["**/v1/principals?**", "**/v1/access-tokens**"]) {
        await page.route(
          pattern,
          (route) => route.fulfill(problem(403, "FORBIDDEN")),
        );
      }
      await page.route(
        "**/v1/access-bindings**",
        (route) => route.fulfill(problem(404, "NOT_FOUND")),
      );
      await page.goto("/settings/organization/service-accounts");
      await expect(page.getByTestId("org-access-forbidden")).toContainText(
        "Admins only",
      );
      await expect(page.getByTestId("org-access-error")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Try again" }))
        .toHaveCount(0);
    });

    test("service accounts and tokens stay on their own page", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/service-accounts");
      await expect(page.locator("main h1"))
        .toHaveText("Service accounts & tokens");
      await expect(page.getByTestId(`org-access-account-${BOT_PRINCIPAL}`))
        .toContainText("ci-deployer");
      await expect(page.getByTestId(`org-access-token-${TOK_1}`))
        .toContainText("ending 9d2f");
    });

    test("inviting a guest adds a pending invitation and cancelling removes it", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      const dialog = page.getByTestId("org-access-invite-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel("Email address")).toBeFocused();
      await dialog.getByLabel("Email address").fill("guest@example.test");
      await dialog.getByLabel("Organization role").selectOption("guest");
      await dialog.getByTestId("org-access-invite-send").click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId("org-access-notice")).toContainText(
        "Invitation sent.",
      );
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

    test("Invite people on the Invitations tab sends and lists the invitation there", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access/invitations");
      await page.getByTestId("org-access-invite").click();
      const dialog = page.getByTestId("org-access-invite-dialog");
      await dialog.getByLabel("Email address").fill("guest@example.test");
      await dialog.getByLabel("Organization role").selectOption("guest");
      await dialog.getByTestId("org-access-invite-send").click();
      await expect(page.getByTestId(`org-access-invitation-${INV_2}`))
        .toContainText("guest@example.test");
      await expect(dialog).toBeHidden();
      expect(sent(world, "POST", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(1);
    });

    test("Cancel closes the invite dialog and keeps nothing", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      const dialog = page.getByTestId("org-access-invite-dialog");
      await dialog.getByLabel("Email address").fill("draft@example.test");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await page.getByTestId("org-access-invite").click();
      await expect(dialog.getByLabel("Email address")).toHaveValue("");
      expect(sent(world, "POST", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(0);
    });

    test("changing someone else's role saves on change", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-role-${M_DEV}`).selectOption(
        "viewer",
      );
      await expect(page.getByTestId("org-access-notice")).toContainText(
        "Role saved.",
      );
      await expect(page.getByTestId(`org-access-role-${M_DEV}`))
        .toHaveValue("viewer");
      const patch = sent(
        world,
        "PATCH",
        `/v1/organizations/${ORG}/memberships/${M_DEV}`,
      )[0];
      expect(patch.body).toEqual({ role: "viewer" });
      expect(patch.headers["if-match"]).toBe('"v1"');
    });

    test("changing your own role asks first and Cancel changes nothing", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-role-${M_ADMIN}`).selectOption(
        "viewer",
      );
      const confirm = page.getByTestId("org-access-confirm");
      await expect(confirm).toContainText(
        "You'll lose access to settings that need Admin.",
      );
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toBeHidden();
      await expect(page.getByTestId(`org-access-role-${M_ADMIN}`))
        .toHaveValue("admin");
      expect(
        sent(world, "PATCH", `/v1/organizations/${ORG}/memberships/${M_ADMIN}`),
      ).toHaveLength(0);
    });

    test("confirming a change to your own role sends it", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-role-${M_ADMIN}`).selectOption(
        "developer",
      );
      await page.getByTestId("org-access-confirm-action").click();
      await expect.poll(() =>
        sent(
          world,
          "PATCH",
          `/v1/organizations/${ORG}/memberships/${M_ADMIN}`,
        ).length
      ).toBe(1);
      await expect(page.getByTestId("org-access-forbidden")).toContainText(
        "Admins only",
      );
    });

    test("making the only admin something else warns and puts the role back", async ({ page }) => {
      const world = fullWorld();
      world.roleConflict = true;
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId(`org-access-role-${M_ADMIN}`).selectOption(
        "viewer",
      );
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId("org-access-notice")).toContainText(
        /is the only admin\. Make someone else an admin first\./,
      );
      await expect(page.getByTestId(`org-access-role-${M_ADMIN}`))
        .toHaveValue("admin");
    });

    test("removing a member asks first, then sends the removal", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      if (viewport.name === "desktop") {
        await page.getByTestId(`org-access-member-remove-${M_VIEWER}`).click();
      } else {
        await page.getByRole("button", { name: /More.*Priya Nair/ }).click();
        await page.getByRole("dialog", { name: /More actions/ }).getByRole(
          "button",
          { name: "Remove", exact: true },
        ).click();
      }
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId(`org-access-member-${M_VIEWER}`))
        .toHaveCount(0);
      const removal = sent(
        world,
        "DELETE",
        `/v1/organizations/${ORG}/memberships/${M_VIEWER}`,
      )[0];
      expect(removal.headers["if-match"]).toBe('"v1"');
    });

    test("you cannot remove yourself", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/access");
      if (viewport.name === "desktop") {
        await expect(
          page.getByTestId(`org-access-member-remove-${M_ADMIN}`),
        ).toHaveCount(0);
        await expect(page.getByTestId(`org-access-member-${M_ADMIN}`))
          .toContainText("You can't remove yourself.");
        await expect(page.getByTestId("org-access-member-remove-self"))
          .toBeDisabled();
        await expect(page.getByTestId("org-access-member-remove-self"))
          .toHaveAccessibleDescription("You can't remove yourself.");
        const appsX = await page
          .getByRole("button", { name: /^Apps and repositories for / })
          .evaluateAll((buttons) =>
            buttons.map((button) => {
              const box = button.getBoundingClientRect();
              return { x: Math.round(box.x), height: Math.round(box.height) };
            })
          );
        expect(new Set(appsX.map((box) => box.x)).size).toBe(1);
        await still(page, "members-self-row");
      } else {
        await page.getByRole("button", { name: /More.*Ada Rivera/ }).click();
        await expect(
          page.getByRole("dialog", { name: /More actions/ }).getByRole(
            "button",
            { name: "Remove", exact: true },
          ),
        )
          .toBeDisabled();
      }
    });

    test("removing a member the server refuses leaves them and says why", async ({ page }) => {
      const world = fullWorld();
      world.lastAdminConflict = true;
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      if (viewport.name === "desktop") {
        await page.getByTestId(`org-access-member-remove-${M_VIEWER}`).click();
      } else {
        await page.getByRole("button", { name: /More.*Priya Nair/ }).click();
        await page.getByRole("dialog", { name: /More actions/ }).getByRole(
          "button",
          { name: "Remove", exact: true },
        ).click();
      }
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId("org-access-notice")).toContainText(
        "without an admin",
      );
      await expect(page.getByTestId(`org-access-member-${M_VIEWER}`))
        .toBeVisible();
    });

    test("Apps and repositories adds and removes a scoped role", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await openAppsAndRepositories(page, viewport.name, "Priya Nair");
      const dialog = page.getByTestId("org-access-scoped-dialog");
      await expect(dialog).toContainText("Access to apps and repositories");
      await dialog.getByLabel("Give access to").selectOption("repository");
      await dialog.getByLabel("Application or repository").selectOption(
        REPO_ID,
      );
      await dialog.getByTestId("org-access-binding-add").click();
      await expect(dialog).toContainText("Repository · Viewer · acme/oven-api");
      expect(sent(world, "POST", "/v1/access-bindings")[0].body).toEqual({
        principalId: VIEWER_PRINCIPAL,
        roleKey: "viewer",
        scopeType: "repository",
        scopeId: REPO_ID,
      });
      await dialog.getByRole("button", { name: "Remove acme/oven-api" })
        .click();
      await page.getByTestId("org-access-confirm-action").click();
      await expect(dialog).not.toContainText("acme/oven-api");
      expect(
        sent(world, "DELETE", `/v1/access-bindings/${BIND_2}`)[0]
          .headers["if-match"],
      ).toBe('"v1"');
    });

    test("a scoped role needs a choice before it is added", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await openAppsAndRepositories(page, viewport.name, "Priya Nair");
      const dialog = page.getByTestId("org-access-scoped-dialog");
      await dialog.getByTestId("org-access-binding-add").click();
      await expect(dialog).toContainText("Choose");
      expect(sent(world, "POST", "/v1/access-bindings")).toHaveLength(0);
    });

    test("a connected app is revoked after a confirmation", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.route("**/v1/me/connected-clients/*", (route) => {
        world.clients = [];
        return route.fulfill({ status: 204 });
      });
      await page.goto("/settings/organization/access");
      await page.getByRole("button", { name: "Revoke Bakery CLI" }).click();
      await expect(page.getByTestId("org-access-confirm")).toContainText(
        "This app can no longer act as you in this organization.",
      );
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId("org-access-clients")).toContainText(
        "No connected apps",
      );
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
      test(`an address refused as ${reason} gets a field error that keeps the address`, async ({ page }) => {
        const world = fullWorld();
        world.inviteConflict = reason;
        await accessFixture(page, world);
        await page.goto("/settings/organization/access");
        await page.getByTestId("org-access-invite").click();
        const dialog = page.getByTestId("org-access-invite-dialog");
        await dialog.getByLabel("Email address").fill("sam@example.test");
        await dialog.getByTestId("org-access-invite-send").click();
        await expect(dialog).toContainText(message);
        await expect(dialog.getByLabel("Email address")).toHaveValue(
          "sam@example.test",
        );
        await expect(page.getByTestId("org-access-notice")).toHaveCount(0);
        await still(page, `invite-${reason}`);
      });
    }

    test("an invitation email without an @ gets the same inline error, not the browser's bubble", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      const dialog = page.getByTestId("org-access-invite-dialog");
      await dialog.getByLabel("Email address").fill("not-an-email");
      await dialog.getByTestId("org-access-invite-send").click();
      await expect(dialog).toContainText(
        "Enter a valid email address, like name@example.com.",
      );
      await expect(dialog.getByLabel("Email address")).toHaveAttribute(
        "aria-invalid",
        "true",
      );
      expect(sent(world, "POST", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(0);
      await still(page, "invite-invalid-email");
    });

    test("an invitation email over 254 characters is refused before anything is sent", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/access");
      await page.getByTestId("org-access-invite").click();
      const dialog = page.getByTestId("org-access-invite-dialog");
      await dialog.getByLabel("Email address").fill(
        `${"a".repeat(250)}@example.test`,
      );
      await dialog.getByTestId("org-access-invite-send").click();
      await expect(dialog).toContainText(
        "An email address can be at most 254 characters.",
      );
      expect(sent(world, "POST", `/v1/organizations/${ORG}/invitations`))
        .toHaveLength(0);
    });

    test("an invitation's cancel button names the invitation it cancels", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/access/invitations");
      await expect(page.getByTestId(`org-access-cancel-${INV_1}`))
        .toHaveAccessibleName("Cancel invitation to sam@example.test");
    });

    test("a service account token is shown once, then revoked", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId(`org-access-new-token-${BOT_PRINCIPAL}`).click();
      await page.getByLabel("Token name").fill("release");
      await page.getByLabel("Scope").selectOption("bakery:read");
      await expect(page.getByTestId("org-access-token-dialog")).toContainText(
        "Can only read. A scope never adds access.",
      );
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-secret")).toHaveText(
        "bk_live_4c81SECRET_e07a",
      );
      const posted = sent(world, "POST", "/v1/access-tokens")[0];
      expect(posted.body).toMatchObject({
        principalId: BOT_PRINCIPAL,
        name: "release",
        scopes: ["bakery:read"],
      });
      await page.getByTestId("org-access-token-done").click();
      await expect(page.getByTestId("org-access-token-secret")).toHaveCount(0);
      await page.reload();
      await expect(page.getByText("bk_live_4c81SECRET_e07a")).toHaveCount(0);
      await expect(page.getByTestId(`org-access-token-${TOK_2}`)).toBeVisible();

      await page.getByTestId(`org-access-revoke-${TOK_1}`).click();
      await page.getByTestId("org-access-confirm-action").click();
      await expect(page.getByTestId(`org-access-token-${TOK_1}`)).toHaveCount(
        0,
      );
      await expect(page.getByTestId("org-access-notice")).toContainText(
        "Token revoked.",
      );
      const revoke = sent(world, "DELETE", `/v1/access-tokens/${TOK_1}`)[0];
      expect(revoke.headers["if-match"]).toBe('"v1"');
    });

    test("a personal token form has no service account box", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await page.getByRole("tab", { name: "Personal tokens" }).click();
      await page.getByTestId("org-access-new-personal-token").click();
      const dialog = page.getByTestId("org-access-token-dialog");
      await expect(dialog).toContainText("New personal token");
      await expect(dialog.getByLabel("Service account")).toHaveCount(0);
      await dialog.getByLabel("Token name").fill("laptop");
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-secret")).toBeVisible();
      const posted = sent(world, "POST", "/v1/access-tokens")[0];
      expect(posted.body).not.toHaveProperty("principalId");
    });

    test("a new token dialog takes focus, and Cancel closes it and returns focus to its button", async ({ page }) => {
      await accessFixture(page, fullWorld());
      await page.goto("/settings/organization/service-accounts");
      const dialog = page.getByTestId("org-access-token-dialog");
      const service = page.getByTestId(`org-access-new-token-${BOT_PRINCIPAL}`);
      await service.click();
      await expect(dialog.getByLabel("Token name")).toBeFocused();
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(service).toBeFocused();
      await page.getByRole("tab", { name: "Personal tokens" }).click();
      const personal = page.getByTestId("org-access-new-personal-token");
      await personal.click();
      await expect(dialog.getByLabel("Token name")).toBeFocused();
      await still(page, "personal-token-form");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(personal).toBeFocused();
    });

    test("a token is created for the account whose button opened the dialog", async ({ page }) => {
      const world = fullWorld();
      world.principals.push(
        principal(SECOND_BOT, "nightly-runner", "service", ADMIN_PRINCIPAL),
      );
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      const dialog = page.getByTestId("org-access-token-dialog");
      for (
        const [bot, account, name] of [
          [BOT_PRINCIPAL, "ci-deployer", "release"],
          [SECOND_BOT, "nightly-runner", "nightly"],
        ]
      ) {
        await page.getByTestId(`org-access-new-token-${bot}`).click();
        await expect(dialog).toContainText(`New token for ${account}`);
        await expect(dialog.getByLabel("Token name")).toHaveValue("");
        await dialog.getByLabel("Token name").fill(name);
        await page.getByTestId("org-access-token-create").click();
        await expect(page.getByTestId("org-access-token-secret")).toBeVisible();
        await page.getByTestId("org-access-token-done").click();
      }
      const posts = sent(world, "POST", "/v1/access-tokens");
      expect(
        posts.map((item) =>
          (item.body as { principalId?: string }).principalId
        ),
      )
        .toEqual([BOT_PRINCIPAL, SECOND_BOT]);
    });

    test("Escape keeps the new token dialog open while the token is being created", async ({ page }) => {
      await accessFixture(page, fullWorld());
      const held = Promise.withResolvers<void>();
      await page.route("**/v1/access-tokens", async (route) => {
        if (route.request().method() === "POST") await held.promise;
        await route.fallback();
      });
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId(`org-access-new-token-${BOT_PRINCIPAL}`).click();
      await page.getByLabel("Token name").fill("release");
      await page.getByTestId("org-access-token-create").click();
      const dialog = page.getByTestId("org-access-token-dialog");
      await expect(dialog).toHaveAttribute("aria-busy", "true");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      held.resolve();
      await expect(page.getByTestId("org-access-token-secret")).toBeVisible();
    });

    test("an unnamed token is refused in the dialog before anything is sent", async ({ page }) => {
      const world = fullWorld();
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await page.getByTestId(`org-access-new-token-${BOT_PRINCIPAL}`).click();
      await page.getByTestId("org-access-token-create").click();
      await expect(page.getByTestId("org-access-token-dialog")).toContainText(
        "Name the token.",
      );
      expect(sent(world, "POST", "/v1/access-tokens")).toHaveLength(0);
    });

    test("an expired token that was never used says both and can still be revoked", async ({ page }) => {
      const world = fullWorld();
      world.tokens = [{
        ...personalToken(TOK_MINE, ADMIN_PRINCIPAL, "laptop"),
        expiresAt: "2020-01-01T00:00:00.000Z",
      }];
      await accessFixture(page, world);
      await page.goto("/settings/organization/service-accounts");
      await expect(
        page.getByTestId(`org-access-account-${BOT_PRINCIPAL}`),
      ).toContainText("No live tokens");
      await page.getByRole("tab", { name: "Personal tokens" }).click();
      const row = page.getByTestId(`org-access-personal-token-${TOK_MINE}`);
      await expect(row).toContainText("Expired");
      await expect(row).toContainText("Never");
      await expect(
        page.getByTestId(`org-access-revoke-personal-${TOK_MINE}`),
      ).toBeEnabled();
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
        page.getByRole("tab", { name: "Your personal tokens" }),
      ).toHaveCount(0);
      await expect(page.getByTestId(`org-access-account-${BOT_PRINCIPAL}`))
        .toContainText("Created by");
      await page.getByRole("tab", { name: "Personal tokens", exact: true })
        .click();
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
      await expect(page.getByTestId("org-access-accounts")).toContainText(
        "You see the service accounts you created. Admins see all of them.",
      );
      await expect(page.getByTestId("org-access-accounts")).not.toContainText(
        "Created by",
      );
      await page.getByRole("tab", { name: "Your personal tokens" }).click();
      const row = page.getByTestId(`org-access-personal-token-${TOK_MINE}`);
      await expect(row).toContainText("laptop");
      await expect(row).not.toContainText("You");
      if (viewport.name === "desktop") {
        await expect(
          page.getByTestId("org-access-personal-tokens").getByRole(
            "columnheader",
          ),
        ).toHaveText(["Token", "Scope", "Expires", "Last used", "Actions"]);
      }
    });
  });
}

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
          await page.waitForLoadState("networkidle");
          await page.screenshot({
            path: `${shotDir}/${screen.name}-${shape.name}-light.png`,
            fullPage: true,
          });
        }
      });
    }
  });
}
