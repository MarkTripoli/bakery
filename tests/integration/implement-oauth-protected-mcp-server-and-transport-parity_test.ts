import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  call,
  type Fixture,
  type Json,
  seed,
} from "../helpers/account-settings.ts";
import { SkillFileStore } from "../../apps/server/src/modules/catalog/storage.ts";
import {
  authRequest,
  authTestOrigin,
  cleanupAuthFixture,
  openAuthFixture,
  userIdFor,
} from "../helpers/auth.ts";
import {
  authorize,
  callTool,
  codeFrom,
  connectClient,
  consentQuery,
  exchangeCode,
  listTools,
  mcpRequest,
  type McpResult,
  OAUTH_ISSUER,
  pkcePair,
  registerTestClient,
  submitConsent,
} from "../helpers/oauth-mcp.ts";

/** Token `iat` and the revoke epoch are whole seconds; a re-consent must land in a later second. */
const NEXT_SECOND_MS = 1_100;

async function cleanupOAuth(
  fixture: Fixture,
  emails: readonly string[],
  clientIds: readonly string[],
) {
  const users = await fixture.pgDatabase.query<{ id: string }>(
    'select id from public."user" where email = any($1::text[])',
    [emails],
  );
  await fixture.pgDatabase.query(
    "delete from bakery.oauth_grant_revocations where user_id = any($1::uuid[])",
    [users.rows.map(({ id }) => id)],
  );
  await fixture.pgDatabase.query(
    "delete from bakery.oauth_grant_activity where user_id = any($1::uuid[])",
    [users.rows.map(({ id }) => id)],
  );
  await fixture.pgDatabase.query(
    `delete from public.verification
      where position('"type":"authorization_code"' in value) > 0
        and exists (
          select 1 from unnest($1::text[]) as client_id
          where position('"client_id":' || to_json(client_id)::text in value) > 0
        )`,
    [clientIds],
  );
  await cleanupAuthFixture(fixture.pgDatabase, emails);
  await fixture.pgDatabase.query(
    'delete from public."oauthClient" where "clientId" = any($1::text[])',
    [clientIds],
  );
}

async function listGrants(fixture: Fixture, cookie: string) {
  const response = await call(
    fixture,
    "GET",
    "/v1/me/connected-clients",
    cookie,
  );
  assertEquals(response.status, 200, await response.clone().text());
  return (await response.json() as { items: Json[] }).items;
}

async function revokeGrant(fixture: Fixture, cookie: string, grantId: string) {
  return await call(
    fixture,
    "DELETE",
    `/v1/me/connected-clients/${grantId}`,
    cookie,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function challengeOf(response: Response): string {
  return response.headers.get("www-authenticate") ?? "";
}

Deno.test("a pre-registered client uses PKCE, calls tools, is listed, and revoke beats re-consent for the old token", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture, { name: "Harness" });
    clientIds.push(clientId);
    const first = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    // Fixed tools plus the catalog tools read+operate allow, in a fixed order.
    assertEquals(await listTools(fixture, first.accessToken), [
      "bakery_applications_get",
      "bakery_applications_list",
      "bakery_artifactAccess_grant",
      "bakery_artifactAccess_list",
      "bakery_artifactAccess_revoke",
      "bakery_artifactAccess_sharers",
      "bakery_artifactComments_create",
      "bakery_artifactComments_list",
      "bakery_artifactComments_listAcrossVersions",
      "bakery_artifactComments_mentionCandidates",
      "bakery_artifactComments_update",
      "bakery_artifactStorage_get",
      "bakery_artifactVersions_content",
      "bakery_artifactVersions_create",
      "bakery_artifactVersions_extract",
      "bakery_artifactVersions_import",
      "bakery_artifactVersions_list",
      "bakery_artifactVersions_probe",
      "bakery_artifacts_create",
      "bakery_artifacts_get",
      "bakery_artifacts_list",
      "bakery_blobUploads_complete",
      "bakery_blobUploads_limits",
      "bakery_blobUploads_part",
      "bakery_blobUploads_start",
      "bakery_contextPacks_build",
      "bakery_conversationAccess_list",
      "bakery_conversationAccess_revoke",
      "bakery_conversationAccess_sharers",
      "bakery_conversationTurns_cancel",
      "bakery_conversationTurns_get",
      "bakery_conversationTurns_list",
      "bakery_conversationTurns_retry",
      "bakery_conversations_create",
      "bakery_conversations_get",
      "bakery_conversations_list",
      "bakery_conversations_mentionCandidates",
      "bakery_conversations_update",
      "bakery_files_library",
      "bakery_files_search",
      "bakery_messages_create",
      "bakery_messages_list",
      "bakery_previews_list",
      "bakery_questions_answer",
      "bakery_questions_get",
      "bakery_questions_list",
      "bakery_repositories_get",
      "bakery_repositories_list",
      "bakery_repositoryRulePreviews_createForRepository",
      "bakery_repositoryRules_getEffective",
      "bakery_runActivity_list",
      "bakery_runSteps_list",
      "bakery_runs_create",
      "bakery_runs_get",
      "bakery_runs_list",
      "bakery_taskAttachments_upload",
      "bakery_taskDependencies_create",
      "bakery_taskDependencies_delete",
      "bakery_tasks_create",
      "bakery_tasks_get",
      "bakery_tasks_list",
      "bakery_tasks_update",
      "bakery_usage_list",
      "bakery_workflowDefinitionProposals_list",
      "organization_get",
      "whoami",
    ]);

    const who = await callTool(fixture, first.accessToken, "whoami");
    assertEquals(who.status, 200);
    const whoBody = await who.json() as McpResult;
    assertEquals(whoBody.result?.isError, undefined);
    assertEquals(
      JSON.parse(whoBody.result!.content![0].text).email,
      seeded.adminEmail,
    );
    const org = await callTool(fixture, first.accessToken, "organization_get");
    const orgBody = await org.json() as McpResult;
    assertEquals(orgBody.result?.isError, undefined);
    assertEquals(
      JSON.parse(orgBody.result!.content![0].text).id,
      seeded.organizationId,
    );

    const [grant] = await listGrants(fixture, seeded.adminCookie);
    assertEquals(grant.clientId, clientId);
    assertEquals(grant.clientName, "Harness");
    assertEquals(grant.organizationId, seeded.organizationId);
    assertEquals(grant.scopes, ["bakery:read", "bakery:operate"]);
    assert(typeof grant.lastUsedAt === "string", "use is recorded");

    const revoked = await revokeGrant(
      fixture,
      seeded.adminCookie,
      grant.id as string,
    );
    assertEquals(revoked.status, 200, await revoked.clone().text());
    assertEquals((await revoked.json() as Json).revoked, true);
    assertEquals(await listGrants(fixture, seeded.adminCookie), []);

    // The same unexpired token is refused at once and told where to reauthorize.
    const refused = await callTool(fixture, first.accessToken, "whoami");
    assertEquals(refused.status, 401);
    assert(
      challengeOf(refused).includes(
        `resource_metadata="${authTestOrigin}/.well-known/oauth-protected-resource/mcp"`,
      ),
    );
    assert(challengeOf(refused).includes('error="invalid_token"'));

    // Re-consent in a later second: the new token works, the old one stays dead.
    await sleep(NEXT_SECOND_MS);
    const second = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    assertNotEquals(second.accessToken, first.accessToken);
    assertEquals(
      (await callTool(fixture, second.accessToken, "whoami")).status,
      200,
    );
    assertEquals(
      (await callTool(fixture, first.accessToken, "whoami")).status,
      401,
    );
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("a token issued in the same second as the revoke fails closed and a later one does not", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    const iat = JSON.parse(
      atob(
        accessToken.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"),
      ),
    ).iat as number;
    const userId = await userIdFor(fixture.pgDatabase, seeded.adminEmail);
    const setEpoch = async (secondsFromIat: number, fraction: string) => {
      await fixture.pgDatabase.query(
        `insert into bakery.oauth_grant_revocations
           (user_id, client_id, organization_id, revoked_at)
         values ($1, $2, $3, to_timestamp($4) + $5::interval)
         on conflict (user_id, client_id, organization_id)
         do update set revoked_at = excluded.revoked_at`,
        [
          userId,
          clientId,
          seeded.organizationId,
          iat + secondsFromIat,
          fraction,
        ],
      );
    };
    // Revoked later within the token's own second: indistinguishable from a
    // pre-revoke token, so it is refused.
    await setEpoch(0, "0.9 seconds");
    assertEquals((await callTool(fixture, accessToken, "whoami")).status, 401);
    await setEpoch(0, "0 seconds");
    assertEquals((await callTool(fixture, accessToken, "whoami")).status, 401);
    // Revoked in an earlier second: the token was issued after it.
    await setEpoch(-1, "0.9 seconds");
    assertEquals((await callTool(fixture, accessToken, "whoami")).status, 200);
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("a pending authorization code is unusable after the grant is revoked", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { verifier, challenge } = await pkcePair();
    const authorized = await authorize(fixture, {
      clientId,
      cookie: seeded.adminCookie,
      challenge,
    });
    const consent = await submitConsent(fixture, {
      cookie: seeded.adminCookie,
      oauthQuery: await consentQuery(authorized),
    });
    const code = await codeFrom(consent);
    const [grant] = await listGrants(fixture, seeded.adminCookie);
    assertEquals(
      (await revokeGrant(fixture, seeded.adminCookie, grant.id as string))
        .status,
      200,
    );
    const exchange = await exchangeCode(fixture, { clientId, code, verifier });
    assert(
      exchange.status >= 400,
      `code redeemed after revoke: ${exchange.status}`,
    );
    assertEquals(
      "access_token" in (await exchange.json() as Json),
      false,
    );
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("revoking another person's grant, or an unknown one, is not found and changes nothing", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), true);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    const [grant] = await listGrants(fixture, seeded.adminCookie);
    assertEquals(await listGrants(fixture, seeded.developerCookie), []);
    assertEquals(
      (await revokeGrant(fixture, seeded.developerCookie, grant.id as string))
        .status,
      404,
    );
    assertEquals(
      (await revokeGrant(fixture, seeded.adminCookie, crypto.randomUUID()))
        .status,
      404,
    );
    assertEquals(
      (await callTool(fixture, accessToken, "whoami")).status,
      200,
    );
    assertEquals((await listGrants(fixture, seeded.adminCookie)).length, 1);
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("scopes are the intersection of the token and the live consent, and discovery is scoped", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);

    // `bakery:operate` covers every read tool, so operate-only consent lists and runs them.
    const operateOnly = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
      scope: "bakery:operate",
    });
    assertEquals(
      (await listTools(fixture, operateOnly.accessToken)).length > 0,
      true,
    );
    assertEquals(
      (await callTool(fixture, operateOnly.accessToken, "whoami")).status,
      200,
    );

    // A fresh full-scope token works until the consent is narrowed underneath it.
    const full = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    assertEquals(
      (await callTool(fixture, full.accessToken, "whoami")).status,
      200,
    );
    await fixture.pgDatabase.query(
      `update public."oauthConsent" set scopes = '["bakery:operate"]'::jsonb
       where "clientId" = $1`,
      [clientId],
    );
    assertEquals(
      (await callTool(fixture, full.accessToken, "whoami")).status,
      200,
    );
    await fixture.pgDatabase.query(
      `update public."oauthConsent" set scopes = '[]'::jsonb where "clientId" = $1`,
      [clientId],
    );
    assertEquals(
      (await callTool(fixture, full.accessToken, "whoami")).status,
      403,
    );
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("losing the membership or the principal stops an unexpired token", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), true);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.developerCookie,
      clientId,
    });
    assertEquals(
      (await callTool(fixture, accessToken, "organization_get")).status,
      200,
    );
    const developerId = await userIdFor(
      fixture.pgDatabase,
      seeded.developerEmail,
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships set status = 'inactive'
       where principal_id = (select id from bakery.principals where provider_user_id = $1)`,
      [developerId],
    );
    assertEquals(
      (await callTool(fixture, accessToken, "organization_get")).status,
      401,
    );
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships set status = 'active'
       where principal_id = (select id from bakery.principals where provider_user_id = $1)`,
      [developerId],
    );
    assertEquals(
      (await callTool(fixture, accessToken, "organization_get")).status,
      200,
    );
    await fixture.pgDatabase.query(
      `update bakery.principals set disabled_at = now() where provider_user_id = $1`,
      [developerId],
    );
    assertEquals(
      (await callTool(fixture, accessToken, "whoami")).status,
      401,
    );
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("a person in two organizations picks the one organization a consent binds", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const created = await fixture.app.fetch(authRequest(
      "/v1/organizations",
      { name: "Second Org", slug: `second-${crypto.randomUUID().slice(0, 8)}` },
      {
        cookie: seeded.adminCookie,
        headers: { "idempotency-key": crypto.randomUUID() },
      },
    ));
    assert(
      created.status === 201 || created.status === 200,
      await created.clone().text(),
    );
    const second = (await created.json() as Json).id as string;
    assertNotEquals(second, seeded.organizationId);

    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { verifier, challenge } = await pkcePair();
    const authorized = await authorize(fixture, {
      clientId,
      cookie: seeded.adminCookie,
      challenge,
    });
    // Two organizations and no choice yet: the provider sends the person to
    // the page that picks one instead of guessing.
    const oauthQuery = await consentQuery(authorized);
    const early = await submitConsent(fixture, {
      cookie: seeded.adminCookie,
      oauthQuery,
    });
    assert(
      early.status >= 400,
      `consent bound without a choice: ${early.status}`,
    );

    const selected = await fixture.app.fetch(authRequest(
      "/api/auth/bakery/oauth/select-organization",
      { organizationId: second },
      { cookie: seeded.adminCookie },
    ));
    assertEquals(selected.status, 200, await selected.clone().text());
    const foreign = await fixture.app.fetch(authRequest(
      "/api/auth/bakery/oauth/select-organization",
      { organizationId: crypto.randomUUID() },
      { cookie: seeded.adminCookie },
    ));
    assertEquals(foreign.status, 403);

    const resumed = await fixture.app.fetch(authRequest(
      "/api/auth/oauth2/continue",
      { postLogin: true, oauth_query: oauthQuery },
      { cookie: seeded.adminCookie },
    ));
    assertEquals(resumed.status, 200, await resumed.clone().text());
    const next = new URL(
      (await resumed.json() as { url: string }).url,
      authTestOrigin,
    );
    const consent = await submitConsent(fixture, {
      cookie: seeded.adminCookie,
      oauthQuery: next.search.slice(1),
    });
    assertEquals(consent.status, 200, await consent.clone().text());
    const token = await exchangeCode(fixture, {
      clientId,
      code: await codeFrom(consent),
      verifier,
    });
    assertEquals(token.status, 200);
    const { access_token: accessToken } = await token.json() as {
      access_token: string;
    };
    const org = await callTool(fixture, accessToken, "organization_get");
    assertEquals(
      JSON.parse(
        ((await org.json()) as McpResult).result!.content![0].text,
      ).id,
      second,
    );
    const [grant] = await listGrants(fixture, seeded.adminCookie);
    assertEquals(grant.organizationId, second);
    await fixture.pgDatabase.query(
      "delete from bakery.organizations where id = $1",
      [second],
    ).catch(() => undefined);
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("discovery documents name the resource, the issuer and no dynamic registration", async () => {
  const fixture = await openAuthFixture();
  try {
    const resource = await fixture.app.fetch(
      new Request(`${authTestOrigin}/.well-known/oauth-protected-resource/mcp`),
    );
    assertEquals(resource.status, 200);
    assertEquals(await resource.json(), {
      resource: `${authTestOrigin}/mcp`,
      authorization_servers: [OAUTH_ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["bakery:read", "bakery:operate", "bakery:admin"],
      resource_name: "Bakery",
    });
    const server = await fixture.app.fetch(
      new Request(
        `${authTestOrigin}/.well-known/oauth-authorization-server/api/auth`,
      ),
    );
    assertEquals(server.status, 200);
    const metadata = await server.json() as Json;
    assertEquals(metadata.issuer, OAUTH_ISSUER);
    assert(
      (metadata.code_challenge_methods_supported as string[]).includes("S256"),
    );
    assertEquals(metadata.registration_endpoint, undefined);
    assert(String(metadata.authorization_endpoint).startsWith(OAUTH_ISSUER));
    assert(String(metadata.token_endpoint).startsWith(OAUTH_ISSUER));
  } finally {
    await fixture.close();
  }
});

type ToolCall = {
  isError?: boolean;
  structuredContent?: {
    status?: number;
    body?: Record<string, unknown>;
    etag?: string;
    problem?: { code: string; status: number };
  };
};

async function tool(
  fixture: Fixture,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCall> {
  const response = await fixture.app.fetch(
    mcpRequest("tools/call", { name, arguments: args }, { token }),
  );
  assertEquals(response.status, 200, await response.clone().text());
  const body = await response.json() as {
    result?: ToolCall;
    error?: unknown;
  };
  assertEquals(body.error, undefined, JSON.stringify(body.error));
  return body.result!;
}

Deno.test("catalog tools run the REST operation: same state, replay, preconditions and fault codes", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture, {
      scopes: ["bakery:read", "bakery:operate", "bakery:admin"],
    });
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
      scope: "bakery:read bakery:operate bakery:admin",
    });
    const org = { "bakery-organization-id": seeded.organizationId };
    assert(
      (await listTools(fixture, accessToken)).includes(
        "bakery_applications_create",
      ),
    );

    // Discovery publishes the operation's own input schema.
    const listed = await fixture.app.fetch(
      mcpRequest("tools/list", {}, { token: accessToken }),
    );
    const createTool = (await listed.json() as {
      result: {
        tools: {
          name: string;
          inputSchema: {
            properties: Record<string, unknown>;
            required?: string[];
          };
        }[];
      };
    }).result.tools.find((t) => t.name === "bakery_applications_create")!;
    for (const field of ["slug", "name", "description", "idempotencyKey"]) {
      assert(field in createTool.inputSchema.properties, field);
    }
    assert(createTool.inputSchema.required?.includes("slug"));

    // Write through MCP; the result is the REST 201 body plus its ETag.
    const key = crypto.randomUUID();
    const input = { slug: "mcp-app", name: "MCP app", description: "" };
    const created = await tool(
      fixture,
      accessToken,
      "bakery_applications_create",
      {
        ...input,
        idempotencyKey: key,
      },
    );
    assertEquals(created.isError, undefined, JSON.stringify(created));
    assertEquals(created.structuredContent?.status, 201);
    const application = created.structuredContent!.body!;
    const id = (application.application as { id: string } | undefined)?.id ??
      application.id as string;
    assert(typeof id === "string");

    // The same key and input replays the original result exactly.
    const replay = await tool(
      fixture,
      accessToken,
      "bakery_applications_create",
      {
        ...input,
        idempotencyKey: key,
      },
    );
    assertEquals(replay.structuredContent, created.structuredContent);
    // The same key with a different input is the REST 422.
    const mismatch = await tool(
      fixture,
      accessToken,
      "bakery_applications_create",
      {
        ...input,
        name: "Other",
        idempotencyKey: key,
      },
    );
    assertEquals(mismatch.isError, true);
    assertEquals(
      mismatch.structuredContent?.problem?.code,
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
    );

    // REST reads what MCP wrote, and both reads agree.
    const restRead = await call(
      fixture,
      "GET",
      `/v1/applications/${id}`,
      seeded.adminCookie,
      { headers: org },
    );
    assertEquals(restRead.status, 200);
    const mcpRead = await tool(
      fixture,
      accessToken,
      "bakery_applications_get",
      {
        id,
      },
    );
    assertEquals(mcpRead.structuredContent?.status, 200);
    assertEquals(mcpRead.structuredContent?.body, await restRead.json());
    const etag = mcpRead.structuredContent?.etag ??
      restRead.headers.get("etag") ?? undefined;

    // Compare-and-set: missing and stale If-Match are the REST 428 and 412.
    const update = { id, name: "Renamed", idempotencyKey: crypto.randomUUID() };
    const missing = await tool(
      fixture,
      accessToken,
      "bakery_applications_update",
      update,
    );
    const restMissing = await call(
      fixture,
      "PATCH",
      `/v1/applications/${id}`,
      seeded.adminCookie,
      {
        headers: { ...org, "idempotency-key": crypto.randomUUID() },
        body: { name: "Renamed" },
      },
    );
    assertEquals(missing.isError, true);
    assertEquals(
      missing.structuredContent?.problem?.code,
      ((await restMissing.json()) as { code: string }).code,
    );
    assertEquals(
      missing.structuredContent?.problem?.status,
      restMissing.status,
    );
    if (etag) {
      const stale = await tool(
        fixture,
        accessToken,
        "bakery_applications_update",
        {
          ...update,
          idempotencyKey: crypto.randomUUID(),
          ifMatch: '"stale"',
        },
      );
      assertEquals(
        stale.structuredContent?.problem?.code,
        "PRECONDITION_FAILED",
      );
      const fresh = await tool(
        fixture,
        accessToken,
        "bakery_applications_update",
        {
          ...update,
          idempotencyKey: crypto.randomUUID(),
          ifMatch: etag,
        },
      );
      assertEquals(fresh.isError, undefined, JSON.stringify(fresh));
      assertEquals(fresh.structuredContent?.status, 200);
    }

    // A missing resource is the REST fault code, as a tool error.
    const unknown = crypto.randomUUID();
    const notFound = await tool(
      fixture,
      accessToken,
      "bakery_applications_get",
      {
        id: unknown,
      },
    );
    const restNotFound = await call(
      fixture,
      "GET",
      `/v1/applications/${unknown}`,
      seeded.adminCookie,
      { headers: org },
    );
    assertEquals(notFound.isError, true);
    assertEquals(
      notFound.structuredContent?.problem?.code,
      ((await restNotFound.json()) as { code: string }).code,
    );
    // A route identifier that URL normalization would collapse ("." / "..")
    // or that carries a path separator is refused before any dispatch, so a
    // tool can never reach a route other than the one its scope was checked for.
    for (const value of [".", "..", "", "a/b", "%2e", "x\\y", "a\ud800b"]) {
      const refused = await tool(fixture, accessToken, "bakery_runs_list", {
        id: value,
      });
      assertEquals(refused.isError, true, `id ${JSON.stringify(value)}`);
      assertEquals(
        refused.structuredContent?.problem?.code,
        "MALFORMED_REQUEST",
        `id ${JSON.stringify(value)}`,
      );
    }
    // Header arguments of the wrong type are a validation fault, not dropped.
    for (
      const header of [
        { idempotencyKey: 12345 },
        { idempotencyKey: "" },
        { idempotencyKey: "   " },
        { ifMatch: 123 },
        { ifMatch: "\t " },
        { idempotencyKey: "k\ud800" },
        { idempotencyKey: "k€" },
        { idempotencyKey: "\u3000k" },
        { ifMatch: '"v1"\ufeff' },
        { ifMatch: '"v1"\r\nx-evil: 1' },
      ]
    ) {
      const refused = await tool(
        fixture,
        accessToken,
        "bakery_applications_create",
        {
          slug: "mcp-typed",
          name: "Typed",
          description: "",
          ...header,
        },
      );
      assertEquals(refused.isError, true, JSON.stringify(header));
      assertEquals(
        refused.structuredContent?.problem?.code,
        "MALFORMED_REQUEST",
        JSON.stringify(header),
      );
    }
    const typedRows = await fixture.pgDatabase.query(
      "select 1 from bakery.applications where slug = 'mcp-typed'",
    );
    assertEquals(typedRows.rows.length, 0);

    // Invalid input is a tool error carrying the REST validation code.
    const invalid = await tool(
      fixture,
      accessToken,
      "bakery_applications_get",
      {
        id: "not-a-uuid",
      },
    );
    assertEquals(invalid.isError, true);
    assertEquals(invalid.structuredContent?.problem?.code, "MALFORMED_REQUEST");
  } finally {
    await fixture.pgDatabase.query(
      "delete from bakery.applications where slug = 'mcp-app'",
    );
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("a read+operate grant cannot call an admin catalog tool: 403 before dispatch", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    const response = await fixture.app.fetch(mcpRequest("tools/call", {
      name: "bakery_applications_create",
      arguments: { slug: "denied-app", name: "Denied", description: "" },
    }, { token: accessToken }));
    assertEquals(response.status, 403);
    assert(
      response.headers.get("www-authenticate")?.includes("insufficient_scope"),
    );
    const written = await fixture.pgDatabase.query(
      "select 1 from bakery.applications where slug = 'denied-app'",
    );
    assertEquals(written.rows.length, 0);
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

async function rpc(
  fixture: Fixture,
  token: string,
  method: string,
  params: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fixture.app.fetch(
    mcpRequest(method, params, { token }),
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}

/**
 * A second organization with one principal (no membership, no session),
 * owner-role SQL only: an installation has a single superuser, so `seed`
 * cannot make another.
 */
async function seedForeignOrganization(fixture: Fixture) {
  const db = fixture.pgDatabase;
  const organizationId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const principalId = crypto.randomUUID();
  const slug = `mcp-foreign-${organizationId}`;
  await db.query(
    `insert into public.organization (id,name,slug,"createdAt","updatedAt")
     values ($1,'Foreign Org',$2,now(),now())`,
    [organizationId, slug],
  );
  await db.query(
    `insert into bakery.organizations (id,name,slug,metadata,created_at,updated_at)
     values ($1,'Foreign Org',$2,'{}'::jsonb,now(),now())`,
    [organizationId, slug],
  );
  await db.query(
    `insert into public."user" (id,name,email,"emailVerified","createdAt","updatedAt")
     values ($1,'Foreign Author',$2,true,now(),now())`,
    [userId, `mcp-foreign-${userId}@example.test`],
  );
  await db.query(
    `insert into bakery.principals (id,provider_user_id,display_name,principal_type)
     values ($1,$2,'Foreign Author','human')`,
    [principalId, userId],
  );
  return {
    organizationId,
    principalId,
    async cleanup() {
      await db.query("delete from bakery.organizations where id=$1", [
        organizationId,
      ]);
      await db.query("delete from public.organization where id=$1", [
        organizationId,
      ]);
      await db.query("delete from bakery.principals where id=$1", [
        principalId,
      ]);
      await db.query('delete from public."user" where id=$1', [userId]);
    },
  };
}

async function seedArtifactVersions(
  fixture: Fixture,
  organizationId: string,
  principalId: string,
) {
  const ids = {
    application: crypto.randomUUID(),
    conversation: crypto.randomUUID(),
    task: crypto.randomUUID(),
    artifact: crypto.randomUUID(),
    text: crypto.randomUUID(),
    binary: crypto.randomUUID(),
    multibyte: crypto.randomUUID(),
  };
  const db = fixture.pgDatabase;
  await db.query(
    `insert into bakery.applications (id,organization_id,slug,name)
     values ($1,$2,$3,'MCP artifacts')`,
    [ids.application, organizationId, `mcp-art-${ids.application}`],
  );
  await db.query(
    `insert into bakery.conversations (id,organization_id,application_id,title,created_by)
     values ($1,$2,$3,'MCP artifacts',$4)`,
    [ids.conversation, organizationId, ids.application, principalId],
  );
  await db.query(
    `insert into bakery.tasks (id,organization_id,application_id,conversation_id,title,task_type,status,priority,created_by)
     values ($1,$2,$3,$4,'MCP artifacts','feature','active',50,$5)`,
    [ids.task, organizationId, ids.application, ids.conversation, principalId],
  );
  await db.query(
    `insert into bakery.artifacts (id,organization_id,task_id,artifact_type,name,revision,version)
     values ($1,$2,$3,'plan','mcp source',1,1)`,
    [ids.artifact, organizationId, ids.task],
  );
  // A text version larger than one extraction window, and a PNG.
  const text = new TextEncoder().encode("line of text\n".repeat(8_000));
  const multibyte = new TextEncoder().encode("\u20ac".repeat(30_000));
  const png = new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...new Array(2_000).fill(0x41),
  ]);
  for (
    const [id, revision, content, mediaType] of [
      [ids.text, 1, text, "text/markdown"],
      [ids.binary, 2, png, "image/png"],
      // 90,000 bytes of 3-byte characters: byte 65,536 falls inside one.
      [ids.multibyte, 3, multibyte, "text/plain"],
    ] as const
  ) {
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", content)),
    ).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    await db.query(
      `insert into bakery.artifact_versions (id,organization_id,artifact_id,task_id,author_id,revision,metadata,content,sha256,size_bytes,media_type)
       values ($1,$2,$3,$4,$5,$6,'{}'::jsonb,$7,$8,$9,$10)`,
      [
        id,
        organizationId,
        ids.artifact,
        ids.task,
        principalId,
        revision,
        content,
        digest,
        content.length,
        mediaType,
      ],
    );
  }
  return {
    ids,
    textBytes: text.length,
    pngBase64: btoa(String.fromCharCode(...png)),
  };
}

Deno.test("artifact content reaches MCP only as bounded text or a reference, never as bytes (AC3)", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  const foreignCleanups: (() => Promise<void>)[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    const principalId = (await fixture.pgDatabase.query<{ id: string }>(
      `select p.id from bakery.principals p join public."user" u on u.id = p.provider_user_id
        where u.email = $1`,
      [seeded.emails[0]],
    )).rows[0]!.id;
    const { ids, textBytes, pngBase64 } = await seedArtifactVersions(
      fixture,
      seeded.organizationId,
      principalId,
    );
    const tools = await listTools(fixture, accessToken);
    for (
      const name of [
        "bakery_artifacts_get",
        "bakery_artifactVersions_extract",
        "bakery_artifactVersions_content",
      ]
    ) assert(tools.includes(name), name);

    // The content tool answers with a reference, for text and binary alike.
    for (
      const [id, mediaType, size] of [
        [ids.text, "text/markdown", textBytes],
        [ids.binary, "image/png", 2_008],
      ] as const
    ) {
      const call = await rpc(fixture, accessToken, "tools/call", {
        name: "bakery_artifactVersions_content",
        arguments: { id },
      });
      assertEquals(call.status, 200);
      const result = (call.body as {
        result: { structuredContent: { body: Record<string, unknown> } };
      })
        .result.structuredContent.body;
      assertEquals(result.versionId, id);
      assertEquals(result.mediaType, mediaType);
      assertEquals(result.sizeBytes, size);
      assertEquals(result.resourceUri, `bakery://artifact-versions/${id}`);
      assert(
        String(result.contentUrl).endsWith(
          `/v1/artifact-versions/${id}/content`,
        ),
      );
      assertEquals(
        JSON.stringify(call.body).includes(pngBase64.slice(0, 40)),
        false,
      );
    }

    const templates = await rpc(
      fixture,
      accessToken,
      "resources/templates/list",
      {},
    );
    assertEquals(templates.status, 200);
    assert(
      JSON.stringify(templates.body).includes(
        "bakery://artifact-versions/{id}",
      ),
      JSON.stringify(templates.body),
    );

    // A text version is one bounded window with its digest and range.
    const textRead = await rpc(fixture, accessToken, "resources/read", {
      uri: `bakery://artifact-versions/${ids.text}`,
    });
    assertEquals(textRead.status, 200, JSON.stringify(textRead.body));
    const textContent = (textRead.body as {
      result: {
        contents: {
          text: string;
          mimeType: string;
          _meta: Record<string, unknown>;
          blob?: string;
        }[];
      };
    }).result.contents[0]!;
    assertEquals(textContent.mimeType, "text/markdown");
    assertEquals(new TextEncoder().encode(textContent.text).length, 65_536);
    assertEquals(textContent._meta["bakery/hasMore"], true);
    assertEquals(textContent._meta["bakery/startByte"], 0);
    assertEquals(textContent._meta["bakery/endByteExclusive"], 65_536);
    assertEquals(textContent.blob, undefined);

    // A binary version is a reference: no bytes, no blob.
    const binaryRead = await rpc(fixture, accessToken, "resources/read", {
      uri: `bakery://artifact-versions/${ids.binary}`,
    });
    assertEquals(binaryRead.status, 200, JSON.stringify(binaryRead.body));
    const binaryContent = (binaryRead.body as {
      result: { contents: { text: string; mimeType: string; blob?: string }[] };
    }).result.contents[0]!;
    assertEquals(
      binaryContent.mimeType,
      "application/vnd.bakery.artifact-reference+json",
    );
    assertEquals(binaryContent.blob, undefined);
    assertEquals(JSON.parse(binaryContent.text).sizeBytes, 2_008);
    assertEquals(
      JSON.stringify(binaryRead.body).includes(pngBase64.slice(0, 40)),
      false,
    );

    // An unknown version reveals nothing.
    const unknownId = crypto.randomUUID();
    const unknown = await rpc(fixture, accessToken, "resources/read", {
      uri: `bakery://artifact-versions/${unknownId}`,
    });
    assert("error" in unknown.body, JSON.stringify(unknown.body));
    assertEquals("result" in unknown.body, false);

    // A window never splits a character: it stops at the last whole one.
    const cut = await rpc(fixture, accessToken, "resources/read", {
      uri: `bakery://artifact-versions/${ids.multibyte}`,
    });
    assertEquals(cut.status, 200, JSON.stringify(cut.body));
    const cutContent = (cut.body as {
      result: { contents: { text: string; _meta: Record<string, unknown> }[] };
    }).result.contents[0]!;
    assertEquals(new TextEncoder().encode(cutContent.text).length, 65_535);
    assertEquals(cutContent._meta["bakery/endByteExclusive"], 65_535);
    assertEquals(cutContent._meta["bakery/hasMore"], true);
    assertEquals(cutContent.text.includes("\ufffd"), false);

    // The scope check and the read hold for an upper-case scheme too.
    const upper = await rpc(fixture, accessToken, "resources/read", {
      uri: `BAKERY://artifact-versions/${ids.text}`,
    });
    assertEquals(upper.status, 200, JSON.stringify(upper.body));

    // Another organization's version reads exactly like an unknown one.
    const other = await seedForeignOrganization(fixture);
    foreignCleanups.push(other.cleanup);
    const foreign = await seedArtifactVersions(
      fixture,
      other.organizationId,
      other.principalId,
    );
    for (const id of [foreign.ids.text, foreign.ids.binary]) {
      const crossed = await rpc(fixture, accessToken, "resources/read", {
        uri: `bakery://artifact-versions/${id}`,
      });
      assert("error" in crossed.body, JSON.stringify(crossed.body));
      assertEquals(
        JSON.stringify((crossed.body as { error: unknown }).error).replaceAll(
          id,
          "ID",
        ),
        JSON.stringify((unknown.body as { error: unknown }).error).replaceAll(
          unknownId,
          "ID",
        ),
      );
    }

    // Malformed ids: both tools and REST give the same 400 code (AC2).
    for (const id of ["not-a-uuid", "x' or '1'='1", "a".repeat(10_000)]) {
      for (
        const name of [
          "bakery_artifactVersions_content",
          "bakery_artifactVersions_extract",
        ]
      ) {
        const call = await rpc(fixture, accessToken, "tools/call", {
          name,
          arguments: { id },
        });
        assertEquals(call.status, 200, JSON.stringify(call.body));
        const result = (call.body as {
          result: {
            isError?: boolean;
            structuredContent: { problem?: { code?: string; status?: number } };
          };
        }).result;
        assertEquals(result.isError, true, `${name} ${id.slice(0, 20)}`);
        assertEquals(
          result.structuredContent.problem?.code,
          "MALFORMED_REQUEST",
          `${name} ${id.slice(0, 20)}: ${JSON.stringify(result)}`,
        );
      }
    }
    const rest = await fixture.app.fetch(
      new Request(`${authTestOrigin}/v1/artifact-versions/not-a-uuid/content`, {
        headers: {
          cookie: seeded.adminCookie,
          "Bakery-Organization-Id": seeded.organizationId,
        },
      }),
    );
    assertEquals(rest.status, 400);
    assertEquals(
      (await rest.json() as { code: string }).code,
      "MALFORMED_REQUEST",
    );

    // Lost membership ends access before any read.
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships set status = 'inactive' where principal_id = $1`,
      [principalId],
    );
    const revoked = await rpc(fixture, accessToken, "resources/read", {
      uri: `bakery://artifact-versions/${ids.text}`,
    });
    assertEquals(revoked.status, 401);
    await fixture.pgDatabase.query(
      `update bakery.organization_memberships set status = 'active' where principal_id = $1`,
      [principalId],
    );
  } finally {
    for (const cleanup of foreignCleanups) await cleanup();
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

Deno.test("conversation tools run the REST operation: an MCP-created conversation reads back identically", async () => {
  const fixture = await openAuthFixture();
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const clientId = await registerTestClient(fixture);
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
    });
    const tools = await listTools(fixture, accessToken);
    for (
      const name of [
        "bakery_conversations_create",
        "bakery_conversations_get",
        "bakery_conversations_list",
        "bakery_messages_list",
        "bakery_questions_list",
      ]
    ) assert(tools.includes(name), name);

    const key = crypto.randomUUID();
    const created = await tool(
      fixture,
      accessToken,
      "bakery_conversations_create",
      {
        title: "Planned over MCP",
        idempotencyKey: key,
      },
    );
    assertEquals(created.isError, undefined, JSON.stringify(created));
    assertEquals(created.structuredContent?.status, 201);
    const body = created.structuredContent!.body as Record<string, unknown>;
    const id = ((body.conversation as { id?: string } | undefined)?.id ??
      body.id) as string;
    assert(typeof id === "string", JSON.stringify(body));
    // Same key and input replays the original result.
    const replay = await tool(
      fixture,
      accessToken,
      "bakery_conversations_create",
      {
        title: "Planned over MCP",
        idempotencyKey: key,
      },
    );
    assertEquals(replay.structuredContent, created.structuredContent);

    const rest = await call(
      fixture,
      "GET",
      `/v1/conversations/${id}`,
      seeded.adminCookie,
      { headers: { "bakery-organization-id": seeded.organizationId } },
    );
    assertEquals(rest.status, 200);
    const mcp = await tool(fixture, accessToken, "bakery_conversations_get", {
      id,
    });
    assertEquals(mcp.structuredContent?.body, await rest.json());
    // An unknown conversation is the REST fault code, as a tool error.
    const unknown = await tool(
      fixture,
      accessToken,
      "bakery_conversations_get",
      {
        id: crypto.randomUUID(),
      },
    );
    assertEquals(unknown.isError, true);
    assertEquals(
      unknown.structuredContent?.problem?.code,
      "RESOURCE_NOT_FOUND",
    );

    // Cursors interoperate: a cursor from an MCP page continues over REST and
    // over MCP to the same next page (one cursor secret for both).
    for (const title of ["Planned over MCP", "Planned over MCP"]) {
      const more = await tool(
        fixture,
        accessToken,
        "bakery_conversations_create",
        { title, idempotencyKey: crypto.randomUUID() },
      );
      assertEquals(more.structuredContent?.status, 201, JSON.stringify(more));
    }
    const page1 = await tool(
      fixture,
      accessToken,
      "bakery_conversations_list",
      { limit: 1 },
    );
    const next = (page1.structuredContent?.body as { nextCursor?: string })
      ?.nextCursor;
    assert(typeof next === "string", JSON.stringify(page1));
    const restPage2 = await call(
      fixture,
      "GET",
      `/v1/conversations?limit=1&cursor=${encodeURIComponent(next)}`,
      seeded.adminCookie,
      { headers: { "bakery-organization-id": seeded.organizationId } },
    );
    assertEquals(restPage2.status, 200, await restPage2.clone().text());
    const mcpPage2 = await tool(
      fixture,
      accessToken,
      "bakery_conversations_list",
      { limit: 1, cursor: next },
    );
    assertEquals(mcpPage2.structuredContent?.body, await restPage2.json());
  } finally {
    await fixture.pgDatabase.query(
      "delete from bakery.conversations where title = 'Planned over MCP'",
    );
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
  }
});

async function withUploadClient(
  work: (client: {
    fixture: Fixture;
    token: string;
    run: (name: string, args: Record<string, unknown>) => Promise<ToolCall>;
  }) => Promise<void>,
) {
  const root = await Deno.makeTempDir();
  const store = new SkillFileStore(root);
  await store.initialize();
  const fixture = await openAuthFixture({ skillFileStore: store });
  const seeded = await seed(fixture, crypto.randomUUID(), false);
  const clientIds: string[] = [];
  try {
    const scope = "bakery:read bakery:operate bakery:admin";
    const clientId = await registerTestClient(fixture, {
      scopes: scope.split(" "),
    });
    clientIds.push(clientId);
    const { accessToken } = await connectClient(fixture, {
      cookie: seeded.adminCookie,
      clientId,
      scope,
    });
    await work({
      fixture,
      token: accessToken,
      run: (name, args) =>
        tool(fixture, accessToken, name, {
          idempotencyKey: crypto.randomUUID(),
          ...args,
        }),
    });
  } finally {
    await cleanupOAuth(fixture, seeded.emails, clientIds);
    await fixture.close();
    await Deno.remove(root, { recursive: true });
  }
}

function written(call: ToolCall): Record<string, unknown> {
  assertEquals(call.isError, undefined, JSON.stringify(call));
  return call.structuredContent!.body!;
}

async function textFile(label: string, lines: number) {
  const text = `${label} line of an attached file\n`.repeat(lines);
  const bytes = new TextEncoder().encode(text);
  const sha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  return { content: btoa(text), sizeBytes: bytes.byteLength, sha256 };
}

Deno.test("an agent attaches a file to a task with the upload tool", async () => {
  await withUploadClient(async ({ fixture, token, run }) => {
    const application = written(
      await run("bakery_applications_create", {
        slug: "upload-desk",
        name: "Upload desk",
        description: "",
      }),
    );
    const task = written(
      await run("bakery_tasks_create", {
        applicationId: application.id,
        taskType: "maintenance",
        title: "Read the notes",
        description: "Read the attached notes.",
      }),
    );
    const small = await textFile("small", 8_000);
    assert(small.content.length > 256 * 1024);
    const key = crypto.randomUUID();
    const upload = {
      id: task.id,
      name: "notes.txt",
      mediaType: "text/plain",
      content: small.content,
      idempotencyKey: key,
    };
    const first = await run("bakery_taskAttachments_upload", upload);
    const attached = written(first);
    assertEquals(first.structuredContent?.status, 201);
    assertEquals(attached.name, "notes.txt");
    assertEquals(attached.sha256, small.sha256);
    assertEquals(attached.sizeBytes, small.sizeBytes);
    assertEquals(
      written(await run("bakery_taskAttachments_upload", upload)),
      attached,
    );
    const window = written(
      await run("bakery_artifactVersions_extract", { id: attached.versionId }),
    );
    assertEquals(window.sha256, small.sha256);

    const taken = await run("bakery_taskAttachments_upload", {
      ...upload,
      idempotencyKey: crypto.randomUUID(),
    });
    assertEquals(taken.structuredContent?.problem?.status, 409);

    const parts = await textFile("parts", 4_000);
    const session = written(
      await run("bakery_blobUploads_start", {
        sha256: parts.sha256,
        sizeBytes: parts.sizeBytes,
        mediaType: "text/plain",
      }),
    );
    written(
      await run("bakery_blobUploads_part", {
        id: session.id,
        partNumber: "1",
        sha256: parts.sha256,
        content: parts.content,
      }),
    );
    const blob = written(
      await run("bakery_blobUploads_complete", { id: session.id }),
    );
    const fromBlob = written(
      await run("bakery_taskAttachments_upload", {
        id: task.id,
        name: "parts.txt",
        mediaType: "text/plain",
        blobId: blob.id,
      }),
    );
    assertEquals(fromBlob.sha256, parts.sha256);

    for (
      const source of [{}, { content: btoa("both"), blobId: blob.id }]
    ) {
      const refused = await run("bakery_taskAttachments_upload", {
        id: task.id,
        name: "refused.txt",
        mediaType: "text/plain",
        ...source,
      });
      assertEquals(refused.structuredContent?.problem?.code, "UNPROCESSABLE");
    }
    const wrongKind = await run("bakery_taskAttachments_upload", {
      id: task.id,
      name: "refused.txt",
      mediaType: "image/png",
      content: btoa("not an image"),
    });
    assertEquals(
      wrongKind.structuredContent?.problem?.code,
      "UNPROCESSABLE",
    );
    written(
      await run("bakery_taskAttachments_upload", {
        id: task.id,
        name: "refused.txt",
        mediaType: "text/plain",
        content: btoa("accepted once the call is right"),
      }),
    );

    const oversized = await fixture.app.fetch(
      mcpRequest("tools/call", {
        name: "bakery_tasks_create",
        arguments: {
          applicationId: application.id,
          taskType: "maintenance",
          title: "Too large",
          description: "x".repeat(70 * 1024),
        },
      }, { token }),
    );
    assertEquals(oversized.status, 413, await oversized.text());
  });
});
