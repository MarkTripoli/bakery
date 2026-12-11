import { test } from "node:test";
import { assert, assertEquals } from "../helpers/assert.ts";
import { descriptionDefectKind } from "../../packages/contracts/src/description-quality.ts";
import {
  catalogActions,
  contractSchemas,
} from "../../packages/contracts/src/contracts.ts";
import { createIntegrationsActionRegistry } from "../../apps/server/src/modules/integrations/actions.ts";
import { rolePermissions } from "../../apps/server/src/modules/auth/application/permissions.ts";
import type { PgDatabase } from "../../apps/server/src/platform/database.ts";
import { createFakeGitHubApp } from "../helpers/fake-github-app.ts";
import { activateDeployedIntegrations } from "../../apps/server/src/modules/catalog/integration-gate.ts";
import { deployedIntegrations } from "../../apps/server/src/modules/catalog/integration-gate-registry.ts";

const entries = Object.fromEntries(
  catalogActions.map((entry) => [entry.action, entry]),
);

function registry() {
  return createIntegrationsActionRegistry({} as PgDatabase, {
    publicBaseUrl: "https://bakery.example.test",
    github: createFakeGitHubApp().client,
    cursorSecret: "contract-test-cursor-secret-0123456789abcdef",
    integrationRegistry: activateDeployedIntegrations(deployedIntegrations),
  });
}

const ownLinkErrors = [
  "AUTH_REQUIRED",
  "AUTH_INVALID",
  "AUTH_EXPIRED",
  "AUTH_FORBIDDEN",
  "SESSION_REQUIRED",
  "RESOURCE_NOT_FOUND",
  "MALFORMED_REQUEST",
];

const linkOperations = [
  {
    action: "mySlackLink.get",
    method: "GET",
    path: "/v1/me/slack-link",
    access: "Any member linking self",
    permission: "ownIdentityLink:read",
    input: "Empty",
    output: "MySlackLink",
    event: "",
    errors: ownLinkErrors,
  },
  {
    action: "mySlackLinkAttempts.create",
    method: "POST",
    path: "/v1/me/slack-link/attempts",
    access: "Any member linking self",
    permission: "ownIdentityLink:write",
    input: "Empty",
    output: "MySlackLinkAttemptCreated",
    event: "",
    errors: [...ownLinkErrors, "STATE_CONFLICT", "DEPENDENCY_UNAVAILABLE"],
  },
  {
    action: "mySlackLink.delete",
    method: "DELETE",
    path: "/v1/me/slack-link",
    access: "Any member linking self",
    permission: "ownIdentityLink:write",
    input: "Empty",
    output: "MySlackLink",
    event: "integration.identity_link_changed",
    errors: ownLinkErrors,
  },
  {
    action: "externalIdentityLinks.list",
    method: "GET",
    path: "/v1/integration-connections/{id}/identity-links",
    access: "Admin",
    permission: "externalIdentityLink:read",
    input: "CursorQuery",
    output: "IdentityLinkedPeople",
    event: "",
    errors: ["AUTH_REQUIRED", "AUTH_FORBIDDEN", "INVALID_CURSOR"],
  },
  {
    action: "externalIdentityLinks.delete",
    method: "DELETE",
    path: "/v1/integration-connections/{id}/identity-links/{linkId}",
    access: "Admin",
    permission: "integrationConnection:manage",
    input: "Empty",
    output: "NoContent",
    event: "integration.identity_link_changed",
    errors: [
      "AUTH_REQUIRED",
      "AUTH_FORBIDDEN",
      "RESOURCE_NOT_FOUND",
      "STATE_CONFLICT",
      "PRECONDITION_FAILED",
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
    ],
  },
] as const;

test("the Slack link operations keep their catalog method, path, access, permission, shapes and problem codes", () => {
  const actions = registry();
  for (const expected of linkOperations) {
    const entry = entries[expected.action];
    assert(entry !== undefined, expected.action);
    assertEquals(entry.method, expected.method, expected.action);
    assertEquals(entry.path, expected.path, expected.action);
    assertEquals(entry.access, expected.access, expected.action);
    assertEquals(entry.permission, expected.permission, expected.action);
    assertEquals(entry.input, expected.input, expected.action);
    assertEquals(entry.output, expected.output, expected.action);
    assertEquals(entry.event, expected.event, expected.action);
    assertEquals(
      entry.organizationContext,
      "required_authenticated_context",
      expected.action,
    );
    for (const code of expected.errors) {
      assert(entry.errors.includes(code), `${expected.action} ${code}`);
    }
    const action = actions.get(expected.action);
    assertEquals(action.method, expected.method, expected.action);
    assertEquals(action.policy.access, expected.access, expected.action);
    assertEquals(
      action.policy.organizationContext,
      "required_authenticated_context",
      expected.action,
    );
    assertEquals(action.input, contractSchemas[expected.input]);
    assertEquals(action.output, contractSchemas[expected.output]);
  }
  assertEquals(
    entries["externalIdentityLinks.delete"].idempotency,
    "Idempotency-Key + If-Match required",
  );
  assertEquals(
    registry().get("externalIdentityLinks.delete").explicitIdempotency,
    "key-and-if-match",
  );
  assertEquals(entries["mySlackLink.get"].mcp, null);
  assertEquals(entries["mySlackLinkAttempts.create"].mcp, null);
  assertEquals(entries["mySlackLink.delete"].mcp, null);
});

test("the Slack identity callback is a bound-attempt redirect that takes only the provider's redirect fields", () => {
  const entry = entries["integrationAuth.slackIdentityCallback"];
  assertEquals(entry.method, "GET");
  assertEquals(entry.path, "/v1/integration-auth/slack/identity-callback");
  assertEquals(
    entry.access,
    "Bound Bakery-authenticated identity-link attempt",
  );
  assertEquals(entry.permission, null);
  assertEquals(entry.input, "OAuthCallback");
  assertEquals(entry.output, "AuthRedirect");
  assertEquals(entry.event, "integration.identity_link_changed");
  assertEquals(entry.organizationContext, "derived_bound_auth_attempt");
  assertEquals(entry.mcp, null);
  for (const code of ["AUTH_INVALID", "MALFORMED_REQUEST", "STATE_CONFLICT"]) {
    assert(entry.errors.includes(code), code);
  }
  const action = registry().get("integrationAuth.slackIdentityCallback");
  assertEquals(action.method, "GET");
  assertEquals(action.policy.organizationContext, "derived_bound_auth_attempt");
  assertEquals(action.input, contractSchemas.OAuthCallback);
  assertEquals(action.output, contractSchemas.AuthRedirect);
  const callback = contractSchemas.OAuthCallback;
  assert(callback.safeParse({ state: "s", code: "c" }).success);
  assert(callback.safeParse({ state: "s", error: "access_denied" }).success);
  for (
    const invalid of [
      { code: "c" },
      { state: "s", code: "c", organizationId: crypto.randomUUID() },
      { state: "s", code: "c", teamId: "T0OTHERTEAM" },
      { state: "s", code: "c", userId: "U0OTHERUSER" },
      { state: "s".repeat(4097), code: "c" },
    ]
  ) {
    assert(
      !callback.safeParse(invalid).success,
      JSON.stringify(invalid).slice(0, 80),
    );
  }
});

test("Slack intake carries no member permission and requires a current linked human for privileged commands", () => {
  for (
    const [action, path, input] of [
      ["intake.slack.events", "/v1/webhooks/slack/events", "SlackEvent"],
      ["intake.slack.commands", "/v1/webhooks/slack/commands", "SlackCommand"],
      [
        "intake.slack.interactions",
        "/v1/webhooks/slack/interactions",
        "SlackInteraction",
      ],
    ] as const
  ) {
    const entry = entries[action];
    assertEquals(entry.method, "POST", action);
    assertEquals(entry.path, path, action);
    assertEquals(entry.permission, null, action);
    assertEquals(entry.input, input, action);
    assertEquals(entry.output, "SlackAcknowledgment", action);
    assert(entry.access.includes("verified workspace/channel binding"), action);
    assert(
      entry.access.includes("current linked human for privileged commands"),
      action,
    );
    assert(entry.errors.includes("AUTH_INVALID"), action);
    assertEquals(entry.mcp, null, action);
  }
});

test("every role links its own Slack account, and only an administrator reads or removes other people's links", () => {
  for (const role of ["admin", "developer", "viewer"] as const) {
    const granted: readonly string[] = rolePermissions[role];
    assert(granted.includes("ownIdentityLink:read"), role);
    assert(granted.includes("ownIdentityLink:write"), role);
  }
  const admin: readonly string[] = rolePermissions.admin;
  assert(admin.includes("externalIdentityLink:read"));
  assert(admin.includes("integrationConnection:manage"));
  for (const role of ["developer", "viewer", "guest"] as const) {
    const granted: readonly string[] = rolePermissions[role];
    assert(!granted.includes("externalIdentityLink:read"), role);
    assert(!granted.includes("integrationConnection:manage"), role);
  }
  assertEquals(rolePermissions.guest.length, 0);
});

test("the member's own link read names states only and carries no Slack id, token or email", () => {
  const schema = contractSchemas.MySlackLink;
  const shape = (schema as unknown as { shape: Record<string, unknown> }).shape;
  assertEquals(Object.keys(shape).sort(), [
    "connection",
    "linkedAt",
    "removedAt",
    "state",
    "workspaceName",
  ]);
  assert(schema.safeParse({ connection: "none", state: "not_linked" }).success);
  assert(
    schema.safeParse({
      connection: "working",
      workspaceName: "Test Workspace",
      state: "linked",
      linkedAt: "2026-11-30T12:00:00.000Z",
    }).success,
  );
  for (
    const invalid of [
      { connection: "working", state: "pending" },
      { connection: "enterprise", state: "not_linked" },
      { connection: "working", state: "linked", slackUserId: "U0MEMBER01" },
      { connection: "working", state: "linked", token: "xoxp-x" },
      { connection: "working", state: "linked", email: "a@example.com" },
    ]
  ) {
    assert(!schema.safeParse(invalid).success, JSON.stringify(invalid));
  }
  const created = contractSchemas.MySlackLinkAttemptCreated;
  const createdShape = (created as unknown as {
    shape: Record<string, unknown>;
  }).shape;
  assertEquals(Object.keys(createdShape).sort(), [
    "authorizationUrl",
    "expiresAt",
  ]);
  assert(
    created.safeParse({
      authorizationUrl: "https://slack.com/openid/connect/authorize?state=s",
      expiresAt: "2026-11-30T12:15:00.000Z",
    }).success,
  );
  assert(
    !created.safeParse({
      authorizationUrl: "not a url",
      expiresAt: "2026-11-30T12:15:00.000Z",
    }).success,
  );
  for (const field of [...Object.keys(shape), ...Object.keys(createdShape)]) {
    assert(!/token|secret|nonce|email|userId|cipher/i.test(field), field);
  }
});

test("the Slack link schemas each carry a meaningful description on the schema and every field", () => {
  for (
    const name of [
      "MySlackLink",
      "MySlackLinkAttemptCreated",
      "IdentityLinkedPeople",
      "OAuthCallback",
      "AuthRedirect",
    ] as const
  ) {
    const schema = contractSchemas[name];
    assertEquals(
      descriptionDefectKind(schema.description, name),
      undefined,
      name,
    );
    const shape = (schema as unknown as {
      shape: Record<string, { description?: string }>;
    }).shape;
    for (const [field, child] of Object.entries(shape)) {
      assertEquals(
        descriptionDefectKind(child.description, `${name}.${field}`),
        undefined,
        `${name}.${field}`,
      );
    }
  }
});
