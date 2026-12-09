import { StandardError } from "@bakery/contracts/http";
import {
  type LinearReferenceTarget,
  parseLinearReferenceKey,
} from "@bakery/contracts/references";
import type { SecretsKeyConfig } from "@bakery/config";
import { boundImplementInstructions as cut } from "@bakery/contracts/workflow-presets";
import {
  type PgDatabase,
  type PgTransactionClient,
  withPgTransaction,
} from "../../../../platform/database.ts";
import { spendRateLimitAttempt } from "../../../auth/adapters/rate-limit-postgres.ts";
import { openInstallationSecret } from "../../../secrets/installation-secrets.ts";
import type {
  LinearHandle,
  LinearIssueHit,
  LinearReferenceReader,
  ReferenceDetail,
  ReferenceRead,
} from "../../../work/reference-reader.ts";
import { decodeSecretSlots } from "../../provider-credential-port.ts";

export const LINEAR_REFERENCE_BODY_MAX = 40_000;
export const LINEAR_REFERENCE_COMMENT_MAX = 4_000;
export const LINEAR_REFERENCE_COMMENTS = 50;
const COMMENTS_REQUESTED = LINEAR_REFERENCE_COMMENTS + 1;
const RESPONSE_MAX_BYTES = 1_000_000;
const READS_PER_PERSON = { max: 100, windowMs: 5 * 60_000 };
const SEARCHES_PER_PERSON = { max: 300, windowMs: 5 * 60_000 };
const LINEAR_GRAPHQL = new URL("https://api.linear.app/graphql");

const SUMMARY_QUERY = `
  query BakeryReferenceSummary($teamKey: String!, $number: Float!) {
    issues(
      filter: { team: { key: { eq: $teamKey } }, number: { eq: $number } }
      first: 1
    ) {
      nodes { identifier title url state { name } }
    }
  }
`;

const SEARCH_QUERY = `
  query BakeryReferenceSearch($term: String!, $first: Int!) {
    searchIssues(term: $term, first: $first) {
      nodes { identifier title url state { name type } }
    }
  }
`;

const RECENT_QUERY = `
  query BakeryReferenceRecent($first: Int!) {
    issues(
      first: $first
      orderBy: updatedAt
      filter: { state: { type: { nin: ["completed", "canceled"] } } }
    ) {
      nodes { identifier title url state { name type } }
    }
  }
`;

const CONTENT_QUERY = `
  query BakeryReferenceContent($teamKey: String!, $number: Float!, $comments: Int!) {
    issues(
      filter: { team: { key: { eq: $teamKey } }, number: { eq: $number } }
      first: 1
    ) {
      nodes {
        identifier
        title
        url
        description
        state { name }
        team { name }
        assignee { name }
        creator { name }
        labels { nodes { name } }
        comments(first: $comments) {
          nodes { body createdAt user { name } }
        }
      }
    }
  }
`;

type Named = { name?: string | null } | null | undefined;

type IssueNode = {
  identifier?: string;
  title?: string;
  url?: string;
  description?: string | null;
  state?: (Named & { type?: string }) | null;
  team?: Named;
  assignee?: Named;
  creator?: Named;
  labels?: { nodes?: Named[] } | null;
  comments?: {
    nodes?: {
      body?: string | null;
      createdAt?: string;
      user?: Named;
    }[];
  } | null;
};

type GraphqlResponse = {
  data?: {
    issues?: { nodes?: IssueNode[] } | null;
    searchIssues?: { nodes?: IssueNode[] } | null;
  } | null;
  errors?: unknown[];
};

const CONTROL_OR_BIDI = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

const oneLine = (value: string, max: number) =>
  cut(value.replace(CONTROL_OR_BIDI, " ").replace(/\s+/g, " ").trim(), max);

const timestampOf = (value: string | undefined) =>
  value !== undefined && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : "unknown time";

async function boundedText(response: Response): Promise<string | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > RESPONSE_MAX_BYTES) return null;
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    received += part.value.byteLength;
    if (received > RESPONSE_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(part.value, { stream: true });
  }
  return text + decoder.decode();
}

const nameOf = (value: Named) => value?.name ?? "nobody";

function documentOf(issue: IssueNode, withContent: boolean): string {
  const labels = (issue.labels?.nodes ?? []).flatMap((label) =>
    label?.name ? [oneLine(label.name, 100)] : []
  );
  const lines = [
    `Team: ${oneLine(nameOf(issue.team), 200)}`,
    `State: ${oneLine(nameOf(issue.state), 100)}`,
    `Assignee: ${oneLine(nameOf(issue.assignee), 200)}`,
    `Created by: ${oneLine(nameOf(issue.creator), 200)}`,
    `Labels: ${labels.length === 0 ? "none" : labels.join(", ")}`,
    "",
    "## Description",
    "",
    cut(issue.description ?? "", LINEAR_REFERENCE_BODY_MAX) || "None.",
    "",
  ];
  if (!withContent) return lines.join("\n");
  const fetched = issue.comments?.nodes ?? [];
  const comments = fetched.slice(0, LINEAR_REFERENCE_COMMENTS);
  lines.push("## Comments", "");
  if (comments.length === 0) lines.push("None.", "");
  if (fetched.length > LINEAR_REFERENCE_COMMENTS) {
    lines.push(
      `Only the first ${LINEAR_REFERENCE_COMMENTS} are included.`,
      "",
    );
  }
  for (const comment of comments) {
    lines.push(
      `### ${oneLine(nameOf(comment.user), 200)}, ${
        timestampOf(comment.createdAt)
      }`,
      "",
      cut(comment.body ?? "", LINEAR_REFERENCE_COMMENT_MAX),
      "",
    );
  }
  return lines.join("\n");
}

export type LinearReferenceReaderDependencies = Readonly<{
  database: PgDatabase;
  secretsKey: SecretsKeyConfig | undefined;
  fetch?: typeof fetch;
}>;

async function accessToken(
  database: PgDatabase,
  secretsKey: SecretsKeyConfig | undefined,
  organizationId: string,
  connectionId: string,
): Promise<string | null> {
  return await withPgTransaction(database, async (transaction) => {
    const found = await transaction.query<{ secretId: string | null }>(
      `select installation.credential_secret_id as "secretId"
         from bakery.integration_connections connection
         join bakery.integration_installations installation
           on installation.id = connection.installation_id
          and installation.status = 'enabled'
        where connection.organization_id = $1 and connection.id = $2
          and connection.provider = 'linear'
          and connection.archived_at is null
          and connection.status = 'enabled'`,
      [organizationId, connectionId],
    );
    const secretId = found.rows[0]?.secretId ?? null;
    if (secretId === null) return null;
    const stored = await openInstallationSecret(
      transaction,
      secretsKey,
      secretId,
    );
    const token = decodeSecretSlots(stored, ["access_token"]).access_token;
    return token === undefined
      ? null
      : new TextDecoder().decode(token).trim() || null;
  });
}

const isTimeout = (reason: unknown) =>
  reason instanceof DOMException && reason.name === "TimeoutError";

function logFailure(reason: string): void {
  console.warn(JSON.stringify({
    event: "references.linear_read_failed",
    error: reason,
  }));
}

function failureOf(error: unknown): ReferenceRead {
  if (error instanceof StandardError && error.code === "STATE_CONFLICT") {
    return { kind: "no_access" };
  }
  logFailure(error instanceof Error ? error.name : "unknown");
  return { kind: "unavailable" };
}

export function createLinearReferenceReader(
  dependencies: LinearReferenceReaderDependencies,
): LinearReferenceReader {
  const { database, secretsKey } = dependencies;
  const send = dependencies.fetch ?? fetch;

  async function locate(
    transaction: PgTransactionClient,
    request: Readonly<{ organizationId: string; principalId: string }>,
  ) {
    const found = await transaction.query<{ id: string }>(
      `select connection.id
         from bakery.integration_connections connection
         join bakery.integration_installations installation
           on installation.id = connection.installation_id
          and installation.status = 'enabled'
        where connection.organization_id = $1 and connection.provider = 'linear'
          and connection.status = 'enabled' and connection.archived_at is null
        order by connection.created_at, connection.id
        limit 1`,
      [request.organizationId],
    );
    const row = found.rows[0];
    return row === undefined
      ? { kind: "no_access" as const, reason: "not_connected" as const }
      : {
        kind: "readable" as const,
        handle: {
          organizationId: request.organizationId,
          principalId: request.principalId,
          connectionId: row.id,
        },
      };
  }

  async function read(
    handle: Parameters<LinearReferenceReader["read"]>[0],
    target: LinearReferenceTarget,
    detail: ReferenceDetail,
    signal: AbortSignal,
  ): Promise<ReferenceRead> {
    const parts = parseLinearReferenceKey(target.key);
    if (parts === null) return { kind: "not_found" };
    try {
      const retryAfter = await spendRateLimitAttempt(
        database,
        `bakery:reference-reads:${handle.organizationId}:${handle.principalId}`,
        READS_PER_PERSON,
        Date.now(),
      );
      if (retryAfter !== undefined) return { kind: "unavailable" };
      const token = await accessToken(
        database,
        secretsKey,
        handle.organizationId,
        handle.connectionId,
      );
      if (token === null) return { kind: "no_access" };
      const withContent = detail === "content";
      const response = await send(LINEAR_GRAPHQL, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          query: withContent ? CONTENT_QUERY : SUMMARY_QUERY,
          variables: {
            teamKey: parts.teamKey,
            number: parts.number,
            ...(withContent ? { comments: COMMENTS_REQUESTED } : {}),
          },
        }),
      });
      if (response.status === 401 || response.status === 403) {
        return { kind: "no_access" };
      }
      if (!response.ok) return { kind: "unavailable" };
      const text = await boundedText(response);
      if (text === null) {
        logFailure("response_too_large");
        return { kind: "unavailable" };
      }
      const parsed = JSON.parse(text) as GraphqlResponse;
      if (parsed.errors !== undefined && parsed.errors.length > 0) {
        return { kind: "unavailable" };
      }
      const issue = parsed.data?.issues?.nodes?.[0];
      if (issue === undefined) return { kind: "not_found" };
      return {
        kind: "read",
        type: "linear.issue",
        key: target.key,
        title: oneLine(issue.title ?? target.key, 500),
        state: issue.state?.name ? oneLine(issue.state.name, 100) : null,
        href: typeof issue.url === "string" &&
            issue.url.startsWith("https://linear.app/")
          ? issue.url
          : null,
        document: documentOf(issue, withContent),
      };
    } catch (error) {
      if (signal.aborted) return { kind: "unavailable" };
      return failureOf(error);
    }
  }

  async function search(
    handle: LinearHandle,
    request: Readonly<{ text: string; limit: number }>,
    signal: AbortSignal,
  ): Promise<readonly LinearIssueHit[]> {
    if (request.limit < 1) return [];
    try {
      const retryAfter = await spendRateLimitAttempt(
        database,
        `bakery:reference-search:${handle.organizationId}:${handle.principalId}`,
        SEARCHES_PER_PERSON,
        Date.now(),
      );
      if (retryAfter !== undefined) return [];
      const token = await accessToken(
        database,
        secretsKey,
        handle.organizationId,
        handle.connectionId,
      );
      if (token === null) return [];
      const text = request.text.trim();
      const response = await send(LINEAR_GRAPHQL, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          query: text === "" ? RECENT_QUERY : SEARCH_QUERY,
          variables: text === ""
            ? { first: request.limit }
            : { term: text, first: request.limit },
        }),
      });
      if (!response.ok) {
        logFailure(`status_${response.status}`);
        return [];
      }
      const body = await boundedText(response);
      if (body === null) {
        logFailure("response_too_large");
        return [];
      }
      const parsed = JSON.parse(body) as GraphqlResponse;
      if (parsed.errors !== undefined && parsed.errors.length > 0) {
        logFailure("graphql_errors");
        return [];
      }
      const nodes = text === ""
        ? parsed.data?.issues?.nodes
        : parsed.data?.searchIssues?.nodes;
      return (nodes ?? []).flatMap((node) =>
        node.identifier !== undefined &&
          parseLinearReferenceKey(node.identifier) !== null &&
          node.state?.type !== "completed" && node.state?.type !== "canceled"
          ? [{
            key: node.identifier,
            title: oneLine(node.title ?? node.identifier, 500),
            state: node.state?.name ? oneLine(node.state.name, 100) : null,
            href: typeof node.url === "string" &&
                node.url.startsWith("https://linear.app/")
              ? node.url
              : null,
          }]
          : []
      ).slice(0, request.limit);
    } catch (error) {
      if (signal.aborted && !isTimeout(signal.reason)) return [];
      if (isTimeout(signal.reason)) logFailure("timeout");
      else failureOf(error);
      return [];
    }
  }

  return { locate, read, search };
}
