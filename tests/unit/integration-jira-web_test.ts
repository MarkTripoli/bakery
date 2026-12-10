import { test } from "node:test";
import { assertEquals } from "../helpers/assert.ts";
import type { ApiFailure } from "../../apps/web/src/api/client.ts";
import {
  jiraDetailsOf,
  jiraFailureOf,
  jiraFieldErrors,
  jiraStateOf,
  siteHostOf,
  siteOriginOf,
} from "../../apps/web/src/pages/integrations/providers/jira/model.ts";

const problem = (
  code: string,
  status: number,
  extra: Record<string, unknown> = {},
): ApiFailure => ({
  kind: "problem",
  problem: {
    type: "about:blank",
    title: code,
    status,
    code,
    retryable: false,
    detail: "x",
    requestId: "r",
    traceId: "t",
    ...extra,
  },
});

test("a pasted Jira address is cut to its host", () => {
  assertEquals(
    siteHostOf("https://Acme.atlassian.net/jira/software"),
    "acme.atlassian.net",
  );
  assertEquals(siteHostOf("  acme.atlassian.net/  "), "acme.atlassian.net");
  assertEquals(siteHostOf("acme.atlassian.net:443"), "acme.atlassian.net");
  assertEquals(
    siteOriginOf("acme.atlassian.net"),
    "https://acme.atlassian.net",
  );
});

test("empty or malformed fields are named, a fixed site is not checked", () => {
  const empty = { site: "", email: "", token: "" };
  assertEquals(Object.keys(jiraFieldErrors(empty, { siteFixed: false })), [
    "site",
    "email",
    "token",
  ]);
  assertEquals(Object.keys(jiraFieldErrors(empty, { siteFixed: true })), [
    "email",
    "token",
  ]);
  assertEquals(
    jiraFieldErrors(
      { site: "acme.atlassian.net", email: "ada@example.com", token: "t" },
      { siteFixed: false },
    ),
    {},
  );
});

test("each server answer maps to one failure and the fields it marks", () => {
  const unprocessable = (code: string) =>
    problem("UNPROCESSABLE", 422, { issueCodes: [code] });
  assertEquals(jiraFailureOf(unprocessable("site_not_found")), {
    kind: "siteNotFound",
    fields: ["site"],
  });
  assertEquals(jiraFailureOf(unprocessable("credentials_rejected")), {
    kind: "credentialsRejected",
    fields: ["email", "token"],
  });
  assertEquals(
    jiraFailureOf(unprocessable("access_forbidden")).kind,
    "accessForbidden",
  );
  assertEquals(
    jiraFailureOf(unprocessable("site_cannot_change")).kind,
    "siteCannotChange",
  );
  assertEquals(
    jiraFailureOf(problem("PROVIDER_QUOTA_EXCEEDED", 429)).kind,
    "rateLimited",
  );
  assertEquals(
    jiraFailureOf(problem("DEPENDENCY_UNAVAILABLE", 503)).kind,
    "unreachable",
  );
  assertEquals(
    jiraFailureOf(
      problem("STATE_CONFLICT", 409, { reason: "already_connected" }),
    ).kind,
    "alreadyConnected",
  );
  assertEquals(jiraFailureOf({ kind: "network" }).kind, "network");
  assertEquals(jiraFailureOf(problem("INTERNAL", 500)).kind, "saveFailed");
  assertEquals(jiraFailureOf(problem("NOT_FOUND", 404)).kind, "other");
  assertEquals(
    jiraFailureOf(problem("PRECONDITION_FAILED", 412)).kind,
    "stale",
  );
  assertEquals(
    jiraFailureOf(
      problem("UNPROCESSABLE", 422, {
        issues: [{ code: "x", path: "/credentials/email", message: "m" }],
      }),
    ),
    { kind: "invalid", fields: ["email"] },
  );
});

test("details and state read from the connection without any secret", () => {
  const connection = {
    config: {
      site: "https://acme.atlassian.net",
      email: "ada@example.com",
      connectedAs: "Ada Lovelace",
    },
    externalAccountId: "acme.atlassian.net",
  };
  assertEquals(jiraDetailsOf(connection), {
    site: "acme.atlassian.net",
    email: "ada@example.com",
    connectedAs: "Ada Lovelace",
  });
  assertEquals(
    jiraDetailsOf({ config: null, externalAccountId: "acme.atlassian.net" }),
    {
      site: "acme.atlassian.net",
      email: null,
      connectedAs: null,
    },
  );
  assertEquals(
    jiraStateOf({ status: "enabled", health: "healthy" }),
    "connected",
  );
  assertEquals(
    jiraStateOf({ status: "degraded", health: "auth_required" }),
    "needsToken",
  );
  assertEquals(
    jiraStateOf({ status: "enabled", health: "auth_required" }),
    "needsToken",
  );
  assertEquals(
    jiraStateOf({ status: "revoked", health: "unknown" }),
    "removed",
  );
});
