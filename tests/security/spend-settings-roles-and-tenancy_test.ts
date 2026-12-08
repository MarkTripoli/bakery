import { assertEquals } from "@std/assert";
import {
  call,
  openInstallationFixture,
} from "../helpers/installation-settings.ts";
import {
  cleanupSeededOrganizations,
  seedOrganization,
} from "../helpers/coordinator-turns.ts";

type Fixture = Awaited<ReturnType<typeof openInstallationFixture>>;

async function send(
  f: Fixture,
  method: "GET" | "PUT",
  path: string,
  cookie: string,
  organizationId: string,
) {
  const response = await call(f, method, path, cookie, {
    headers: {
      "Bakery-Organization-Id": organizationId,
      "Idempotency-Key": crypto.randomUUID(),
    },
    ...(method === "PUT"
      ? {
        body: path === "/v1/agent-defaults"
          ? { writerAgentId: null, reviewerAgentId: null }
          : { enforceLimits: true },
      }
      : {}),
  });
  const body = await response.json() as Record<string, unknown>;
  return { status: response.status, code: body.code, body };
}

async function stored(f: Fixture, organizationId: string) {
  return (await f.pgDatabase.query<{ settings: string; audits: string }>(
    `select
       (select count(*) from bakery.organization_spend_settings
         where organization_id = $1)::text as settings,
       (select count(*) from bakery.audit_events
         where organization_id = $1
           and operation = 'spendSettings.put')::text as audits`,
    [organizationId],
  )).rows[0];
}

Deno.test("only an organization admin reads or changes spend limits, and only for their own organization", async () => {
  const f = await openInstallationFixture(true);
  try {
    const other = await seedOrganization(f, "spend-other", {
      role: "admin",
      agent: false,
    });
    const becomes = (role: string) =>
      f.pgDatabase.query(
        `update bakery.organization_memberships set role = $3
          where organization_id = $1 and principal_id = $2`,
        [f.organizationId, f.developerId, role],
      );
    for (const role of ["developer", "viewer"]) {
      await becomes(role);
      for (const method of ["GET", "PUT"] as const) {
        const refused = await send(
          f,
          method,
          "/v1/spend-settings",
          f.developerCookie!,
          f.organizationId,
        );
        assertEquals(
          [refused.status, refused.code],
          [403, "AUTH_FORBIDDEN"],
          `${role} ${method}`,
        );
      }
    }
    await becomes("guest");
    const siblingGuest = await send(
      f,
      "PUT",
      "/v1/agent-defaults",
      f.developerCookie!,
      f.organizationId,
    );
    for (const method of ["GET", "PUT"] as const) {
      const guest = await send(
        f,
        method,
        "/v1/spend-settings",
        f.developerCookie!,
        f.organizationId,
      );
      assertEquals(
        [guest.status, guest.code],
        [siblingGuest.status, siblingGuest.code],
        `guest ${method}`,
      );
      assertEquals(guest.status >= 400, true, `guest ${method}`);
    }
    for (const method of ["GET", "PUT"] as const) {
      const sibling = await send(
        f,
        method,
        "/v1/agent-defaults",
        f.adminCookie,
        other.organizationId,
      );
      const foreign = await send(
        f,
        method,
        "/v1/spend-settings",
        f.adminCookie,
        other.organizationId,
      );
      assertEquals(
        [foreign.status, foreign.code],
        [sibling.status, sibling.code],
        method,
      );
      assertEquals(foreign.status >= 400, true, method);
    }
    for (const organizationId of [f.organizationId, other.organizationId]) {
      assertEquals(await stored(f, organizationId), {
        settings: "0",
        audits: "0",
      });
    }
    const own = await send(
      f,
      "PUT",
      "/v1/spend-settings",
      other.cookie,
      other.organizationId,
    );
    assertEquals(own.status, 200, JSON.stringify(own.body));
    const unaffected = await send(
      f,
      "GET",
      "/v1/spend-settings",
      f.adminCookie,
      f.organizationId,
    );
    assertEquals(unaffected.body, { enforceLimits: false, version: 0 });
  } finally {
    await cleanupSeededOrganizations(f);
    await f.finish();
  }
});
