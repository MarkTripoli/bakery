import { StandardError } from "@bakery/contracts/http";
import {
  isJiraSite,
  parseJiraReferenceKey,
  type TrackerReferenceTarget,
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
  ReferenceDetail,
  ReferenceRead,
  TrackerHandle,
  TrackerIssueHit,
  TrackerReader,
} from "../../../work/reference-reader.ts";
import { decodeSecretSlots } from "../../provider-credential-port.ts";
import {
  boundedText,
  isTimeout,
  oneLine,
  timestampOf,
} from "../reference-http.ts";

export const JIRA_REFERENCE_BODY_MAX = 40_000;
export const JIRA_REFERENCE_COMMENT_MAX = 4_000;
export const JIRA_REFERENCE_COMMENTS = 50;
const COMMENTS_REQUESTED = JIRA_REFERENCE_COMMENTS + 1;
const ADF_DEPTH_MAX = 20;
const SEARCH_TERMS_MAX = 5;
const SEARCH_TERM_LENGTH_MAX = 40;
const READS_PER_PERSON = { max: 100, windowMs: 5 * 60_000 };
const SEARCHES_PER_PERSON = { max: 300, windowMs: 5 * 60_000 };
const CLOUD_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GATEWAY = "https://api.atlassian.com/ex/jira";
const SUMMARY_FIELDS = "summary,status";
const CONTENT_FIELDS =
  "summary,status,description,assignee,reporter,labels,project,issuetype";

type Adf = {
  type?: string;
  text?: string;
  content?: Adf[];
  attrs?: Record<string, unknown>;
};

type Named = { displayName?: string | null; name?: string | null } | null;

type IssueFields = {
  summary?: string;
  status?: { name?: string; statusCategory?: { key?: string } } | null;
  description?: Adf | null;
  assignee?: Named;
  reporter?: Named;
  labels?: string[];
  project?: { name?: string; key?: string } | null;
  issuetype?: { name?: string } | null;
};

type IssueBody = { key?: string; fields?: IssueFields };

type CommentsBody = {
  comments?: { author?: Named; created?: string; body?: Adf | string | null }[];
};

type SearchBody = { issues?: IssueBody[] };

const plain = (value: string) =>
  value.replace(
    /\p{Cc}/gu,
    (char) => char === "\n" || char === "\t" ? char : " ",
  );

const attributeText = (node: Adf, name: string) => {
  const value = node.attrs?.[name];
  return typeof value === "string" ? value : "";
};

function inlineText(node: Adf, depth: number): string {
  if (depth > ADF_DEPTH_MAX) return "";
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "mention":
    case "status":
      return attributeText(node, "text");
    case "emoji":
      return attributeText(node, "text") || attributeText(node, "shortName");
    case "inlineCard":
      return attributeText(node, "url");
    default:
      return (node.content ?? []).map((child) => inlineText(child, depth + 1))
        .join("");
  }
}

function blockLines(node: Adf, depth: number): string[] {
  if (depth > ADF_DEPTH_MAX) return [];
  const children = node.content ?? [];
  const nested = () =>
    children.flatMap((child) => blockLines(child, depth + 1));
  switch (node.type) {
    case "paragraph":
      return [inlineText(node, depth)];
    case "heading":
      return [`## ${inlineText(node, depth)}`];
    case "codeBlock":
      return ["```", inlineText(node, depth), "```"];
    case "rule":
      return ["---"];
    case "blockquote":
      return nested().map((line) => `> ${line}`);
    case "bulletList":
    case "orderedList":
      return children.flatMap((item, index) => {
        const marker = node.type === "bulletList" ? "-" : `${index + 1}.`;
        return blockLines(item, depth + 1).map((line, row) =>
          row === 0 ? `${marker} ${line}` : `  ${line}`
        );
      });
    case "listItem":
      return nested();
    case "tableRow":
      return [
        children.map((cell) => blockLines(cell, depth + 1).join(" ")).join(
          " | ",
        ),
      ];
    case "media":
    case "mediaSingle":
    case "mediaGroup":
      return ["[attachment]"];
    case "text":
    case "hardBreak":
    case "mention":
    case "emoji":
    case "inlineCard":
    case "status":
      return [inlineText(node, depth)];
    default:
      return nested();
  }
}

export function adfToText(document: Adf | string | null | undefined): string {
  if (document === null || document === undefined) return "";
  if (typeof document === "string") return plain(document);
  return plain(blockLines(document, 0).join("\n").replace(/\n{3,}/g, "\n\n"))
    .trim();
}

const nameOf = (value: Named | undefined) =>
  value?.displayName ?? value?.name ?? "nobody";

function documentOf(
  issue: IssueBody,
  comments: CommentsBody | null,
): string {
  const fields = issue.fields ?? {};
  const labels = (fields.labels ?? []).map((label) => oneLine(label, 100))
    .filter((label) => label !== "");
  const lines = [
    `Project: ${oneLine(fields.project?.name ?? "unknown", 200)}`,
    `Type: ${oneLine(fields.issuetype?.name ?? "unknown", 100)}`,
    `State: ${oneLine(fields.status?.name ?? "unknown", 100)}`,
    `Assignee: ${oneLine(nameOf(fields.assignee), 200)}`,
    `Reported by: ${oneLine(nameOf(fields.reporter), 200)}`,
    `Labels: ${labels.length === 0 ? "none" : labels.join(", ")}`,
    "",
    "## Description",
    "",
    cut(adfToText(fields.description), JIRA_REFERENCE_BODY_MAX) || "None.",
    "",
  ];
  if (comments === null) return lines.join("\n");
  const fetched = comments.comments ?? [];
  const shown = fetched.slice(0, JIRA_REFERENCE_COMMENTS);
  lines.push("## Comments", "");
  if (shown.length === 0) lines.push("None.", "");
  if (fetched.length > JIRA_REFERENCE_COMMENTS) {
    lines.push(
      `Only the first ${JIRA_REFERENCE_COMMENTS} are included.`,
      "",
    );
  }
  for (const comment of shown) {
    lines.push(
      `### ${oneLine(nameOf(comment.author), 200)}, ${
        timestampOf(comment.created)
      }`,
      "",
      cut(adfToText(comment.body), JIRA_REFERENCE_COMMENT_MAX),
      "",
    );
  }
  return lines.join("\n");
}

export type JiraReferenceReaderDependencies = Readonly<{
  database: PgDatabase;
  secretsKey: SecretsKeyConfig | undefined;
  fetch?: typeof fetch;
}>;

type Access = Readonly<{ base: string; authorization: string }>;

const encode = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)));

async function accessOf(
  database: PgDatabase,
  secretsKey: SecretsKeyConfig | undefined,
  organizationId: string,
  connectionId: string,
): Promise<Access | null> {
  return await withPgTransaction(database, async (transaction) => {
    const found = await transaction.query<
      { secretId: string | null; cloudId: string; site: string }
    >(
      `select installation.credential_secret_id as "secretId",
              installation.external_authorization_id as "cloudId",
              installation.account_login as site
         from bakery.integration_connections connection
         join bakery.integration_installations installation
           on installation.id = connection.installation_id
          and installation.status = 'enabled'
        where connection.organization_id = $1 and connection.id = $2
          and connection.provider = 'jira'
          and connection.archived_at is null
          and connection.status = 'enabled'`,
      [organizationId, connectionId],
    );
    const row = found.rows[0];
    if (row === undefined || row.secretId === null) return null;
    if (!isJiraSite(row.site)) return null;
    const stored = await openInstallationSecret(
      transaction,
      secretsKey,
      row.secretId,
    );
    const slots = decodeSecretSlots(stored, [
      "access_token",
      "email",
      "api_token",
    ]);
    const decode = (slot: Uint8Array | undefined) =>
      slot === undefined ? "" : new TextDecoder().decode(slot).trim();
    const token = decode(slots.access_token);
    if (token !== "" && CLOUD_ID.test(row.cloudId)) {
      return {
        base: `${GATEWAY}/${row.cloudId}`,
        authorization: `Bearer ${token}`,
      };
    }
    const email = decode(slots.email);
    const apiToken = decode(slots.api_token);
    if (email === "" || apiToken === "") return null;
    return {
      base: `https://${row.site}`,
      authorization: `Basic ${encode(`${email}:${apiToken}`)}`,
    };
  });
}

function logFailure(reason: string): void {
  console.warn(JSON.stringify({
    event: "references.jira_read_failed",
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

type Fetched<Body> =
  | Readonly<{ kind: "body"; body: Body }>
  | Readonly<{ kind: "stop"; read: ReferenceRead }>;

const searchTerms = (text: string) =>
  text.replace(/[^\p{L}\p{N}\s_-]/gu, " ").split(/\s+/).map((word) =>
    word.replace(/^[-_]+/, "")
  ).filter((word) => word !== "").slice(0, SEARCH_TERMS_MAX).map((word) =>
    word.slice(0, SEARCH_TERM_LENGTH_MAX)
  );

export function createJiraReferenceReader(
  dependencies: JiraReferenceReaderDependencies,
): TrackerReader {
  const { database, secretsKey } = dependencies;
  const send = dependencies.fetch ?? fetch;

  async function locate(
    transaction: PgTransactionClient,
    request: Readonly<{ organizationId: string; principalId: string }>,
  ) {
    const found = await transaction.query<{ id: string; site: string }>(
      `select connection.id, installation.account_login as site
         from bakery.integration_connections connection
         join bakery.integration_installations installation
           on installation.id = connection.installation_id
          and installation.status = 'enabled'
        where connection.organization_id = $1 and connection.provider = 'jira'
          and connection.status = 'enabled' and connection.archived_at is null
        order by connection.created_at, connection.id
        limit 1`,
      [request.organizationId],
    );
    const row = found.rows[0];
    return row === undefined || !isJiraSite(row.site)
      ? { kind: "no_access" as const, reason: "not_connected" as const }
      : {
        kind: "readable" as const,
        handle: {
          provider: "jira" as const,
          organizationId: request.organizationId,
          principalId: request.principalId,
          connectionId: row.id,
          site: row.site,
        },
      };
  }

  async function get<Body>(
    access: Access,
    path: string,
    signal: AbortSignal,
    missing: readonly number[] = [404],
  ): Promise<Fetched<Body>> {
    const response = await send(`${access.base}${path}`, {
      method: "GET",
      redirect: "error",
      signal,
      headers: {
        accept: "application/json",
        authorization: access.authorization,
      },
    });
    if (response.status === 401 || response.status === 403) {
      return { kind: "stop", read: { kind: "no_access" } };
    }
    if (missing.includes(response.status)) {
      return { kind: "stop", read: { kind: "not_found" } };
    }
    if (!response.ok) {
      logFailure(`status_${response.status}`);
      return { kind: "stop", read: { kind: "unavailable" } };
    }
    const text = await boundedText(response);
    if (text === null) {
      logFailure("response_too_large");
      return { kind: "stop", read: { kind: "unavailable" } };
    }
    return { kind: "body", body: JSON.parse(text) as Body };
  }

  async function read(
    handle: TrackerHandle,
    target: TrackerReferenceTarget,
    detail: ReferenceDetail,
    signal: AbortSignal,
  ): Promise<ReferenceRead> {
    if (
      target.type !== "jira.issue" || parseJiraReferenceKey(target.key) === null
    ) return { kind: "not_found" };
    try {
      const retryAfter = await spendRateLimitAttempt(
        database,
        `bakery:reference-reads:${handle.organizationId}:${handle.principalId}`,
        READS_PER_PERSON,
        Date.now(),
      );
      if (retryAfter !== undefined) return { kind: "unavailable" };
      const access = await accessOf(
        database,
        secretsKey,
        handle.organizationId,
        handle.connectionId,
      );
      if (access === null) return { kind: "no_access" };
      const withContent = detail === "content";
      const issue = await get<IssueBody>(
        access,
        `/rest/api/3/issue/${target.key}?fields=${
          withContent ? CONTENT_FIELDS : SUMMARY_FIELDS
        }`,
        signal,
      );
      if (issue.kind === "stop") return issue.read;
      let comments: CommentsBody | null = null;
      if (withContent) {
        const fetched = await get<CommentsBody>(
          access,
          `/rest/api/3/issue/${target.key}/comment?orderBy=created&maxResults=${COMMENTS_REQUESTED}`,
          signal,
        );
        if (fetched.kind === "stop") return fetched.read;
        comments = fetched.body;
      }
      const fields = issue.body.fields;
      if (fields === undefined) return { kind: "not_found" };
      return {
        kind: "read",
        type: "jira.issue",
        key: target.key,
        title: oneLine(fields.summary ?? target.key, 500),
        state: fields.status?.name ? oneLine(fields.status.name, 100) : null,
        href: handle.site === undefined
          ? null
          : `https://${handle.site}/browse/${target.key}`,
        document: documentOf(issue.body, comments),
      };
    } catch (error) {
      if (signal.aborted) return { kind: "unavailable" };
      return failureOf(error);
    }
  }

  async function search(
    handle: TrackerHandle,
    request: Readonly<{ text: string; limit: number }>,
    signal: AbortSignal,
  ): Promise<readonly TrackerIssueHit[]> {
    if (request.limit < 1) return [];
    try {
      const retryAfter = await spendRateLimitAttempt(
        database,
        `bakery:reference-search:${handle.organizationId}:${handle.principalId}`,
        SEARCHES_PER_PERSON,
        Date.now(),
      );
      if (retryAfter !== undefined) return [];
      const access = await accessOf(
        database,
        secretsKey,
        handle.organizationId,
        handle.connectionId,
      );
      if (access === null) return [];
      const key = request.text.trim().toUpperCase();
      const exact = parseJiraReferenceKey(key) !== null;
      const terms = searchTerms(request.text);
      const jql = exact
        ? `key = "${key}"`
        : terms.length === 0
        ? "statusCategory != Done ORDER BY updated DESC"
        : `statusCategory != Done AND text ~ "${
          terms.map((term) => `${term}*`).join(" ")
        }" ORDER BY updated DESC`;
      const found = await get<SearchBody>(
        access,
        `/rest/api/3/search/jql?jql=${
          encodeURIComponent(jql)
        }&fields=${SUMMARY_FIELDS}&maxResults=${request.limit}`,
        signal,
        exact ? [400, 404] : [404],
      );
      if (found.kind === "stop") return [];
      return (found.body.issues ?? []).flatMap((node) =>
        node.key !== undefined && parseJiraReferenceKey(node.key) !== null &&
          (exact || node.fields?.status?.statusCategory?.key !== "done")
          ? [{
            type: "jira.issue" as const,
            key: node.key,
            title: oneLine(node.fields?.summary ?? node.key, 500),
            state: node.fields?.status?.name
              ? oneLine(node.fields.status.name, 100)
              : null,
            href: handle.site === undefined
              ? null
              : `https://${handle.site}/browse/${node.key}`,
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
