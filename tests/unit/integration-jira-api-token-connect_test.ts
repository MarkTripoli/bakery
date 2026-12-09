import { test } from "node:test";
import { assert, assertEquals, assertFalse } from "../helpers/assert.ts";
import {
  manifestDefects,
  serverProviderDefects,
} from "../../packages/integration-sdk/provider.ts";
import {
  jiraProviderManifest,
  jiraServerProvider,
} from "../../packages/integration-jira/src/server/mod.ts";
import {
  apiTokenProviderOf,
  credentialValuesFor,
  verifyApiToken,
} from "../../apps/server/src/modules/integrations/api-token-connect.ts";
import { JIRA_PROVIDER_IDENTITY } from "../../apps/server/src/modules/integrations/registry.ts";

const SITE = "https://acme.atlassian.net";
const TOKEN = "ATATT-secret-token-value";
const EMAIL = "ada@example.com";
const provider = apiTokenProviderOf(JIRA_PROVIDER_IDENTITY.uuid)!;
const basic = `Basic ${btoa(`${EMAIL}:${TOKEN}`)}`;

type Seen = { url: string; authorization: string | null; redirect: string };

function fakeJira(
  respond: (url: URL) => Response | Promise<Response>,
  seen: Seen[] = [],
) {
  return {
    seen,
    fetcher: async (input: URL, init: RequestInit) => {
      seen.push({
        url: input.href,
        authorization: new Headers(init.headers).get("authorization"),
        redirect: String(init.redirect),
      });
      return await respond(input);
    },
  };
}

const values = () =>
  credentialValuesFor(provider, {
    site: `${SITE}/`,
    email: EMAIL,
    api_token: TOKEN,
  });

const verify = (fake: ReturnType<typeof fakeJira>) =>
  verifyApiToken(
    provider,
    values(),
    fake.fetcher,
    new AbortController().signal,
  );

async function failureOf(fake: ReturnType<typeof fakeJira>) {
  try {
    await verify(fake);
    return "verified";
  } catch (error) {
    const failure = error as {
      code?: string;
      params?: { issues?: { path: string[]; code: string }[] };
    };
    const issue = failure.params?.issues?.[0];
    return issue === undefined
      ? String(failure.code)
      : `${failure.code}:${issue.path.join(".")}:${issue.code}`;
  }
}

test("the Jira manifest and implementation pass the SDK's own checks", () => {
  assertEquals(manifestDefects(jiraProviderManifest), []);
  assertEquals(serverProviderDefects(jiraServerProvider), []);
  assertEquals(jiraProviderManifest.connect.kind, "api-token");
  assertEquals(jiraProviderManifest.slug, "jira");
});

test("credential values are trimmed, the site is reduced to its origin, and unknown fields are refused", () => {
  assertEquals(
    credentialValuesFor(provider, {
      site: ` ${SITE}/ `,
      email: ` ${EMAIL} `,
      api_token: TOKEN,
    }),
    { site: SITE, email: EMAIL, api_token: TOKEN },
  );
  assertEquals(
    (() => {
      try {
        credentialValuesFor(provider, {
          site: SITE,
          email: EMAIL,
          api_token: TOKEN,
          extra: "x",
        });
        return "accepted";
      } catch (error) {
        return (error as { params: { issues: { code: string }[] } }).params
          .issues[0]!.code;
      }
    })(),
    "field_unknown",
  );
});

test("a malformed site or email is refused before any request leaves", () => {
  for (
    const bad of [
      { site: "http://acme.atlassian.net", email: EMAIL, api_token: TOKEN },
      { site: SITE, email: "not-an-email", api_token: TOKEN },
      { site: SITE, email: EMAIL, api_token: "" },
      { site: SITE, email: EMAIL },
    ]
  ) {
    let refused = false;
    try {
      credentialValuesFor(provider, bad);
    } catch {
      refused = true;
    }
    assert(refused);
  }
});

test("a good token is verified with one read-only /myself call and basic auth", async () => {
  const fake = fakeJira(() =>
    Response.json({ displayName: "Ada Lovelace", accountId: "abc" })
  );
  const verified = await verify(fake);
  assertEquals(verified.accountLabel, "Ada Lovelace");
  assertEquals(fake.seen.length, 1);
  assertEquals(fake.seen[0]!.url, `${SITE}/rest/api/3/myself`);
  assertEquals(fake.seen[0]!.authorization, basic);
  assertEquals(fake.seen[0]!.redirect, "manual");
});

test("each Jira answer maps to one plain reason", async () => {
  const answer = (status: number, headers: HeadersInit = {}) =>
    fakeJira(() => new Response("{}", { status, headers }));
  assertEquals(
    await failureOf(answer(401)),
    "UNPROCESSABLE:credentials:credentials_rejected",
  );
  assertEquals(
    await failureOf(answer(403)),
    "UNPROCESSABLE:credentials:access_forbidden",
  );
  assertEquals(
    await failureOf(answer(404)),
    "UNPROCESSABLE:credentials.site:site_not_found",
  );
  assertEquals(
    await failureOf(answer(302, { location: "https://elsewhere.example/" })),
    "UNPROCESSABLE:credentials.site:site_not_found",
  );
  assertEquals(
    await failureOf(answer(429, { "retry-after": "30" })),
    "PROVIDER_QUOTA_EXCEEDED",
  );
  assertEquals(await failureOf(answer(503)), "DEPENDENCY_UNAVAILABLE");
  assertEquals(
    await failureOf(fakeJira(() => Promise.reject(new Error("offline")))),
    "DEPENDENCY_UNAVAILABLE",
  );
});

test("a throttled site's own wait is what the person is told", async () => {
  let wait: unknown;
  try {
    await verify(
      fakeJira(() =>
        new Response("{}", { status: 429, headers: { "retry-after": "42" } })
      ),
    );
  } catch (error) {
    wait = (error as { params: { retryAfterSeconds: number } }).params
      .retryAfterSeconds;
  }
  assertEquals(wait, 42);
});

test("a rejected token never reaches an error, a log line or the account label", async () => {
  const logged: string[] = [];
  const realError = console.error;
  const realLog = console.log;
  console.error = (...args: unknown[]) => logged.push(args.join(" "));
  console.log = (...args: unknown[]) => logged.push(args.join(" "));
  try {
    for (const status of [401, 403, 404, 429, 500]) {
      try {
        await verify(fakeJira(() => new Response(TOKEN, { status })));
      } catch (error) {
        logged.push(JSON.stringify(error), String(error));
      }
    }
  } finally {
    console.error = realError;
    console.log = realLog;
  }
  assertFalse(logged.join("\n").includes(TOKEN));
});

test("a site that is not an Atlassian cloud address is not called", async () => {
  const fake = fakeJira(() => Response.json({ displayName: "x" }));
  let refused = false;
  try {
    await verifyApiToken(
      provider,
      credentialValuesFor(provider, {
        site: "https://internal.example.com",
        email: EMAIL,
        api_token: TOKEN,
      }),
      fake.fetcher,
      new AbortController().signal,
    );
  } catch (error) {
    refused = (error as { code: string }).code === "UNPROCESSABLE";
  }
  assert(refused);
  assertEquals(fake.seen.length, 0);
});
