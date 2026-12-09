import {
  type ApiTokenFailure,
  type ApiTokenProbe,
  type CredentialStrategy,
  defineServerProvider,
  type DriverContext,
  type HealthProbe,
  type InstallationLifecycle,
  type ResourceDiscovery,
} from "@bakery/integration-sdk/provider";
import { jiraProviderManifest } from "../manifest.ts";

const MYSELF_PATH = "/rest/api/3/myself";
const RESPONSE_MAX_BYTES = 65_536;
const ACCOUNT_LABEL_MAX = 200;
const SITE_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/;

type Myself =
  | { displayName: string }
  | { failure: ApiTokenFailure; retryAfterSeconds?: number };

function siteHostOf(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  return url.protocol === "https:" && url.port === "" &&
      SITE_HOST.test(url.hostname)
    ? url.hostname
    : null;
}

function failureOfStatus(status: number): ApiTokenFailure {
  if (status === 401) return "credentials_rejected";
  if (status === 403) return "access_forbidden";
  if (status === 429) return "rate_limited";
  if (status === 404 || (status >= 300 && status < 400)) {
    return "site_not_found";
  }
  return "unreachable";
}

function displayNameOf(body: Uint8Array): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  for (const key of ["displayName", "accountId"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim().slice(0, ACCOUNT_LABEL_MAX);
    }
  }
  return null;
}

async function readMyself(ctx: DriverContext): Promise<Myself> {
  if (siteHostOf(ctx.origin.apiBaseUrl.origin) === null) {
    return { failure: "site_not_found" };
  }
  let response;
  try {
    response = await ctx.provider.send({
      method: "GET",
      path: MYSELF_PATH,
      headers: { accept: "application/json" },
      maxResponseBytes: RESPONSE_MAX_BYTES,
    });
  } catch {
    return { failure: "unreachable" };
  }
  if (response.status === 200) {
    const displayName = displayNameOf(response.body);
    return displayName === null
      ? { failure: "site_not_found" }
      : { displayName };
  }
  const retryAfter = Number(response.headers["retry-after"]);
  return {
    failure: failureOfStatus(response.status),
    ...(Number.isFinite(retryAfter) && retryAfter > 0
      ? { retryAfterSeconds: Math.ceil(retryAfter) }
      : {}),
  };
}

const connect: ApiTokenProbe = {
  async probe(fields, ctx) {
    const host = siteHostOf(fields.site ?? "");
    if (host === null) return { failure: "site_not_found" };
    const outcome = await readMyself(ctx);
    if ("failure" in outcome) {
      return {
        failure: outcome.failure,
        ...(outcome.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: outcome.retryAfterSeconds }),
      };
    }
    return {
      installation: {
        externalAuthorizationId: host,
        externalAccountId: host,
        accountLabel: outcome.displayName,
        grantedPermissions: {},
        origin: ctx.origin,
      },
      credential: { kind: "api-token" },
    };
  },
};

function slotText(secrets: Readonly<Record<string, Uint8Array>>, slot: string) {
  const raw = secrets[slot];
  return raw === undefined ? "" : new TextDecoder().decode(raw).trim();
}

const credentials: CredentialStrategy = {
  secretSlots: ["email", "api_token"],
  mint({ secrets }) {
    const email = slotText(secrets, "email");
    const token = slotText(secrets, "api_token");
    if (email.length === 0 || token.length === 0) {
      throw new Error(
        "Jira needs the email and api_token secret slots to sign a request.",
      );
    }
    return Promise.resolve({
      token: `${email}:${token}`,
      expiresAt: null,
      placement: "basic" as const,
    });
  },
};

const health: HealthProbe = {
  async check(ctx) {
    const outcome = await readMyself(ctx);
    if (!("failure" in outcome)) return { healthy: true };
    if (
      outcome.failure === "credentials_rejected" ||
      outcome.failure === "access_forbidden"
    ) {
      return { healthy: false, reason: "auth_required", retryable: false };
    }
    if (outcome.failure === "site_not_found") {
      return { healthy: false, reason: "provider_removed", retryable: false };
    }
    if (outcome.failure === "rate_limited") {
      return {
        healthy: false,
        reason: "rate_limited",
        retryable: true,
        ...(outcome.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: outcome.retryAfterSeconds }),
      };
    }
    return {
      healthy: false,
      reason: "dependency_unreachable",
      retryable: true,
    };
  },
};

const lifecycle: InstallationLifecycle = {
  onEvent() {
    return Promise.resolve();
  },
};

const discovery: ResourceDiscovery = {
  list() {
    return Promise.resolve({ resources: [], nextCursor: null });
  },
};

export const jiraServerProvider = defineServerProvider(jiraProviderManifest, {
  connect,
  credentials,
  ingress: undefined,
  lifecycle,
  discovery,
  health,
  hostProfile: "jira-api-token",
});
