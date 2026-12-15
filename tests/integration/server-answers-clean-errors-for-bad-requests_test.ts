import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { orgHeader } from "../helpers/account-settings.ts";
import { authTestOrigin } from "../helpers/auth.ts";
import { signIn } from "../helpers/account-settings.ts";
import { parseTotpSecret, totpCode } from "../helpers/totp.ts";
import {
  authRequest,
  call,
  type InstallationFixture,
  openInstallationFixture,
} from "../helpers/installation-settings.ts";

async function withFixture(run: (f: InstallationFixture) => Promise<void>) {
  const f = await openInstallationFixture();
  try {
    await run(f);
  } finally {
    await f.pgDatabase.query(
      `delete from public."rateLimit" where key like 'bakery-password-reset:%'`,
    );
    await f.finish();
  }
}

async function problemCode(response: Response): Promise<string> {
  return (await response.json() as { code: string }).code;
}

function asAdmin(
  f: InstallationFixture,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return call(f, method, path, f.adminCookie, {
    body,
    headers: {
      ...orgHeader(f.organizationId),
      ...(method === "GET" ? {} : { "Idempotency-Key": crypto.randomUUID() }),
      ...headers,
    },
  });
}

async function membershipOf(f: InstallationFixture, principalId: string) {
  const row = await f.pgDatabase.query<{ id: string; version: number }>(
    `select id, version from bakery.organization_memberships
     where organization_id = $1 and principal_id = $2`,
    [f.organizationId, principalId],
  );
  return row.rows[0];
}

test("merge attempts answer 401 to a signed-out caller with or without a pull request", async () => {
  await withFixture(async (f) => {
    for (
      const path of [
        "/v1/merge-attempts",
        "/v1/merge-attempts?pullRequestId=00000000-0000-4000-8000-000000000001",
      ]
    ) {
      const response = await f.app.fetch(
        new Request(`${authTestOrigin}${path}`),
      );
      assertEquals(response.status, 401, path);
      assertEquals(await problemCode(response), "AUTH_REQUIRED");
    }
  });
});

test("a cursor the server never issued gets 400 invalid-cursor on memories and runs", async () => {
  await withFixture(async (f) => {
    const first = await asAdmin(f, "GET", "/v1/memories?limit=1");
    assertEquals(first.status, 200, await first.clone().text());
    const task = crypto.randomUUID();
    for (
      const query of ["cursor=zzz", "cursor=eyJ4IjoxfQ", "cursor=a&cursor=b"]
    ) {
      for (
        const path of [
          `/v1/memories?${query}`,
          `/v1/memories/${crypto.randomUUID()}/revisions?${query}`,
          `/v1/tasks/${task}/runs?${query}`,
        ]
      ) {
        const response = await asAdmin(f, "GET", path);
        assertEquals(
          response.status,
          400,
          `${path} ${await response.clone().text()}`,
        );
        const code = await problemCode(response);
        assert(
          code === "INVALID_CURSOR" || code === "MALFORMED_REQUEST",
          `${path} ${code}`,
        );
      }
    }
    for (
      const path of [
        "/v1/memories?cursor=zzz",
        `/v1/tasks/${task}/runs?cursor=zzz`,
      ]
    ) {
      const response = await asAdmin(f, "GET", path);
      assertEquals(await problemCode(response), "INVALID_CURSOR", path);
    }
  });
});

test("a reset link for the all-zero or all-f principal id is 404, not 500", async () => {
  await withFixture(async (f) => {
    for (
      const principalId of [
        "00000000-0000-0000-0000-000000000000",
        "ffffffff-ffff-ffff-ffff-ffffffffffff",
      ]
    ) {
      const response = await call(
        f,
        "POST",
        "/v1/installation/password-resets",
        f.adminCookie,
        { body: { principalId } },
      );
      assertEquals(response.status, 404, await response.clone().text());
    }
  });
});

test("an invitation for an address with no valid local part or domain is 422 and stores nothing", async () => {
  await withFixture(async (f) => {
    const path = `/v1/organizations/${f.organizationId}/invitations`;
    for (
      const email of ["<script>@x", "jane@", "jane@example", "a b@example.test"]
    ) {
      const response = await asAdmin(f, "POST", path, {
        email,
        role: "viewer",
      });
      assertEquals(
        response.status,
        422,
        `${email} ${await response.clone().text()}`,
      );
    }
    const stored = await f.pgDatabase.query(
      `select 1 from bakery.organization_invitations
       where organization_id = $1 and email in ('<script>@x', 'jane@', 'jane@example')`,
      [f.organizationId],
    );
    assertEquals(stored.rows.length, 0);
    const valid = await asAdmin(f, "POST", path, {
      email: `valid-${crypto.randomUUID()}@example.test`,
      role: "viewer",
    });
    assertEquals(valid.status, 201, await valid.clone().text());
  });
});

test("a membership update needs the current If-Match: 428 when missing, 412 when stale", async () => {
  await withFixture(async (f) => {
    const member = await membershipOf(f, f.developerId!);
    const path =
      `/v1/organizations/${f.organizationId}/memberships/${member.id}`;
    const missing = await asAdmin(f, "PATCH", path, { status: "inactive" });
    assertEquals(missing.status, 428, await missing.clone().text());
    for (const ifMatch of ['"x"', `"v${member.version + 1}"`]) {
      const stale = await asAdmin(f, "PATCH", path, { status: "inactive" }, {
        "If-Match": ifMatch,
      });
      assert(
        stale.status === 412 || stale.status === 428,
        `${ifMatch} ${stale.status} ${await stale.clone().text()}`,
      );
    }
    const wrongVersion = await asAdmin(
      f,
      "PATCH",
      path,
      { status: "inactive" },
      {
        "If-Match": `"v${member.version + 1}"`,
      },
    );
    assertEquals(wrongVersion.status, 412);
    assertEquals(
      (await membershipOf(f, f.developerId!)).version,
      member.version,
    );
    const current = await asAdmin(f, "PATCH", path, { status: "inactive" }, {
      "If-Match": `"v${member.version}"`,
    });
    assertEquals(current.status, 200, await current.clone().text());
  });
});

test("the bootstrap admin's own membership update returns its display name", async () => {
  await withFixture(async (f) => {
    const admin = await membershipOf(f, f.adminId);
    const response = await asAdmin(
      f,
      "PATCH",
      `/v1/organizations/${f.organizationId}/memberships/${admin.id}`,
      { role: "admin" },
      { "If-Match": `"v${admin.version}"` },
    );
    assertEquals(response.status, 200, await response.clone().text());
    const body = await response.json() as { displayName: string };
    assertEquals(body.displayName, "Settings Admin");
  });
});

test("two enable-two-factor requests at once both end cleanly and one secret verifies", async () => {
  await withFixture(async (f) => {
    const enable = () =>
      f.app.fetch(
        authRequest("/api/auth/two-factor/enable", { password: f.password }, {
          cookie: f.developerCookie,
        }),
      );
    const answers = await Promise.all([enable(), enable()]);
    for (const answer of answers) {
      assertEquals(answer.status, 200, await answer.clone().text());
    }
    const [first, last] = await Promise.all(
      answers.map(async (answer) =>
        parseTotpSecret((await answer.json() as { totpURI: string }).totpURI)
      ),
    );
    assert(first !== last);
    const rows = await f.pgDatabase.query<{ verified: boolean | null }>(
      `select factor.verified from public."twoFactor" as factor
       join bakery.principals as principal
         on principal.provider_user_id = factor."userId"
       where principal.id = $1`,
      [f.developerId],
    );
    assertEquals(rows.rows.length, 1);
    assertEquals(rows.rows[0].verified, false);
    const verify = await f.app.fetch(
      authRequest(
        "/api/auth/two-factor/verify-totp",
        { code: await totpCode(last) },
        { cookie: f.developerCookie },
      ),
    );
    assertEquals(verify.status, 200, await verify.clone().text());
  });
});

test("two sessions of one person enabling two-factor at once both end cleanly", async () => {
  await withFixture(async (f) => {
    const secondCookie = await signIn(f, f.developerEmail!, f.password);
    assert(secondCookie !== f.developerCookie);
    const enable = (cookie: string) =>
      f.app.fetch(
        authRequest("/api/auth/two-factor/enable", { password: f.password }, {
          cookie,
        }),
      );
    for (let round = 0; round < 3; round++) {
      const answers = await Promise.all([
        enable(f.developerCookie!),
        enable(secondCookie),
      ]);
      for (const answer of answers) {
        assertEquals(answer.status, 200, await answer.clone().text());
      }
    }
    const rows = await f.pgDatabase.query(
      `select 1 from public."twoFactor" as factor
       join bakery.principals as principal
         on principal.provider_user_id = factor."userId"
       where principal.id = $1`,
      [f.developerId],
    );
    assertEquals(rows.rowCount, 1);
  });
});

test("removing a membership without If-Match answers 428 and a stale one 412", async () => {
  await withFixture(async (f) => {
    const developer = await membershipOf(f, f.developerId!);
    const path =
      `/v1/organizations/${f.organizationId}/memberships/${developer.id}`;
    const missing = await asAdmin(f, "DELETE", path);
    assertEquals(missing.status, 428, await missing.clone().text());
    assertEquals(await problemCode(missing), "PRECONDITION_REQUIRED");
    const stale = await asAdmin(f, "DELETE", path, undefined, {
      "If-Match": `"v${developer.version + 1}"`,
    });
    assertEquals(stale.status, 412, await stale.clone().text());
    assertEquals(await problemCode(stale), "PRECONDITION_FAILED");
    assert(await membershipOf(f, f.developerId!) !== undefined);
    const removed = await asAdmin(f, "DELETE", path, undefined, {
      "If-Match": `"v${developer.version}"`,
    });
    assertEquals(removed.status, 204, await removed.clone().text());
  });
});
