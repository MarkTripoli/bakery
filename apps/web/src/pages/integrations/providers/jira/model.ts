import type {
  ApiFailure,
  IntegrationConnection,
} from "../../../../api/client.ts";
import type { MessageKey } from "@bakery/i18n";

const HOST =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type JiraField = "site" | "email" | "token";

export type JiraValues = {
  readonly site: string;
  readonly email: string;
  readonly token: string;
};

export const EMPTY_JIRA_VALUES: JiraValues = { site: "", email: "", token: "" };

export function siteHostOf(value: string): string {
  const trimmed = value.trim().toLowerCase();
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const host = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
  return host.replace(/^[^@]*@/, "").replace(/:\d+$/, "").replace(/\.$/, "");
}

export function siteOriginOf(value: string): string {
  return `https://${siteHostOf(value)}`;
}

export type JiraFieldErrors = Readonly<Partial<Record<JiraField, MessageKey>>>;

export function jiraFieldErrors(
  values: JiraValues,
  options: { readonly siteFixed: boolean },
): JiraFieldErrors {
  const errors: Partial<Record<JiraField, MessageKey>> = {};
  if (!options.siteFixed && !HOST.test(siteHostOf(values.site))) {
    errors.site = "integrations.jira.error.site";
  }
  if (!EMAIL.test(values.email.trim())) {
    errors.email = "integrations.jira.error.email";
  }
  if (values.token.trim() === "") {
    errors.token = "integrations.jira.error.token";
  }
  return errors;
}

export type JiraFailureKind =
  | "siteNotFound"
  | "credentialsRejected"
  | "accessForbidden"
  | "rateLimited"
  | "unreachable"
  | "network"
  | "alreadyConnected"
  | "siteCannotChange"
  | "stale"
  | "invalid"
  | "saveFailed"
  | "other";

export type JiraFailure = {
  readonly kind: JiraFailureKind;
  readonly fields: readonly JiraField[];
};

const FIELD_OF_PATH: Readonly<Record<string, JiraField>> = {
  "/credentials/site": "site",
  "/credentials/email": "email",
  "/credentials/api_token": "token",
};

export function jiraFailureOf(failure: ApiFailure): JiraFailure {
  if (failure.kind === "network") return { kind: "network", fields: [] };
  if (failure.kind !== "problem") return { kind: "other", fields: [] };
  const { problem } = failure;
  const codes = problem.issueCodes ?? [];
  if (problem.status === 412 || problem.code === "PRECONDITION_FAILED") {
    return { kind: "stale", fields: [] };
  }
  if (problem.code === "UNPROCESSABLE") {
    if (codes.includes("site_not_found")) {
      return { kind: "siteNotFound", fields: ["site"] };
    }
    if (codes.includes("credentials_rejected")) {
      return { kind: "credentialsRejected", fields: ["email", "token"] };
    }
    if (codes.includes("access_forbidden")) {
      return { kind: "accessForbidden", fields: [] };
    }
    if (codes.includes("site_cannot_change")) {
      return { kind: "siteCannotChange", fields: [] };
    }
    const pointed = (problem.issues ?? []).flatMap((issue) => {
      const field = FIELD_OF_PATH[issue.path];
      return field === undefined ? [] : [field];
    });
    return { kind: "invalid", fields: pointed };
  }
  if (problem.code === "PROVIDER_QUOTA_EXCEEDED") {
    return { kind: "rateLimited", fields: [] };
  }
  if (
    problem.code === "DEPENDENCY_UNAVAILABLE" ||
    problem.code === "DEPENDENCY_TIMEOUT"
  ) {
    return { kind: "unreachable", fields: [] };
  }
  if (
    problem.code === "STATE_CONFLICT" && problem.reason === "already_connected"
  ) {
    return { kind: "alreadyConnected", fields: [] };
  }
  return problem.status >= 500
    ? { kind: "saveFailed", fields: [] }
    : { kind: "other", fields: [] };
}

export const FAILURE_KEY: Readonly<Record<JiraFailureKind, MessageKey>> = {
  siteNotFound: "integrations.jira.failure.siteNotFound",
  credentialsRejected: "integrations.jira.failure.credentialsRejected",
  accessForbidden: "integrations.jira.failure.accessForbidden",
  rateLimited: "integrations.jira.failure.rateLimited",
  unreachable: "integrations.jira.failure.unreachable",
  network: "integrations.jira.failure.network",
  alreadyConnected: "integrations.jira.failure.alreadyConnected",
  siteCannotChange: "integrations.jira.failure.siteCannotChange",
  stale: "integrations.jira.failure.stale",
  invalid: "integrations.jira.failure.invalid",
  saveFailed: "integrations.jira.failure.saveFailed",
  other: "integrations.jira.failure.other",
};

export type JiraDetails = {
  readonly site: string;
  readonly email: string | null;
  readonly connectedAs: string | null;
};

function text(record: Readonly<Record<string, unknown>>, key: string) {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function jiraDetailsOf(
  connection: Pick<IntegrationConnection, "config" | "externalAccountId">,
): JiraDetails {
  const config = connection.config !== null &&
      typeof connection.config === "object" && !Array.isArray(connection.config)
    ? connection.config as Readonly<Record<string, unknown>>
    : {};
  const site = text(config, "site");
  return {
    site: site === null ? connection.externalAccountId : siteHostOf(site),
    email: text(config, "email"),
    connectedAs: text(config, "connectedAs"),
  };
}

export type JiraState = "connected" | "needsToken" | "removed";

export function jiraStateOf(
  connection: Pick<IntegrationConnection, "status" | "health">,
): JiraState {
  if (connection.status === "revoked") return "removed";
  return connection.status === "degraded" ||
      connection.health === "auth_required"
    ? "needsToken"
    : "connected";
}
