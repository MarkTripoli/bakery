import type {
  PromptChip,
  PromptMenu,
  PromptMenuItem,
} from "@/components/new-task/composer-types";
import {
  MAX_TASK_REFERENCES,
  type ReferenceType,
} from "@bakery/contracts/references";
import type { Translator } from "@bakery/i18n";
import type {
  ReferenceSearchItem,
  ReferenceSearchResponse,
} from "../../api/client.ts";

export type TagSearch = Readonly<{
  results: ReferenceSearchResponse | undefined;
  failed: boolean;
  pending: boolean;
  onConnect: () => void;
}>;

const GROUP_LABELS = {
  issue: "tasks.composer.prompt.groupIssues",
  pull_request: "tasks.composer.prompt.groupPullRequests",
  repository: "tasks.composer.prompt.groupRepositories",
  connection: "tasks.composer.prompt.groupConnections",
  mcp_server: "tasks.composer.prompt.groupMcpServers",
} as const;

const NAME_KEYS = {
  "github.issue": "tasks.composer.prompt.nameIssue",
  "github.pull_request": "tasks.composer.prompt.namePullRequest",
  "github.repository": "tasks.composer.prompt.nameRepository",
  "mcp.connection": "tasks.composer.prompt.nameMcpServer",
  "linear.issue": "tasks.composer.prompt.nameLinearIssue",
  "jira.issue": "tasks.composer.prompt.nameTrackerIssue",
} as const;

export const NOUN_KEYS = {
  "github.issue": "tasks.composer.prompt.nounIssue",
  "github.pull_request": "tasks.composer.prompt.nounPullRequest",
  "github.repository": "tasks.composer.prompt.nounRepository",
  "linear.issue": "tasks.composer.prompt.nounLinearIssue",
  "jira.issue": "tasks.composer.prompt.nounTrackerIssue",
} as const;

export function providerNameOf(type: string | null): string {
  return type === "linear.issue"
    ? "Linear"
    : type === "jira.issue"
    ? "Jira"
    : "GitHub";
}

export function glyphOf(type: ReferenceType): PromptChip["glyph"] {
  return type === "github.issue"
    ? "issue"
    : type === "github.pull_request"
    ? "branch"
    : type === "mcp.connection"
    ? "plug"
    : type === "linear.issue" || type === "jira.issue"
    ? "issue"
    : "repository";
}

export function nameOf(
  type: keyof typeof NAME_KEYS,
  key: string,
  title: string | null,
  t: Translator,
): string {
  return t(NAME_KEYS[type], {
    number: numberOf(key),
    title: title ?? "",
    name: key,
    provider: providerNameOf(type),
  });
}

function numberOf(key: string): string {
  return key.slice(Math.max(key.lastIndexOf("#"), key.lastIndexOf("!")) + 1);
}

function repositoryOf(key: string): string {
  const end = key.search(/[#!]/);
  return end < 0 ? key : key.slice(0, end);
}

export function referenceChip(
  item: ReferenceSearchItem,
  t: Translator,
): PromptChip | null {
  if (item.type === null) return null;
  const connected = item.type === "mcp.connection";
  return {
    key: item.key,
    type: item.type,
    label: item.title === null || connected
      ? item.label
      : item.label + " · " + item.title,
    name: nameOf(item.type, item.key, connected ? item.label : item.title, t),
    glyph: glyphOf(item.type),
    ...(connected
      ? {
        detail: {
          kind: t("tasks.composer.prompt.nounMcpServer"),
          title: item.label,
          gets: t("tasks.composer.prompt.getsMcpServer"),
        },
      }
      : {}),
  };
}

function rowOf(
  item: ReferenceSearchItem,
  unavailable: ReadonlySet<string>,
  full: boolean,
  search: TagSearch,
  t: Translator,
): PromptMenuItem | null {
  if (item.kind === "connection") {
    if (item.connected) return null;
    return {
      id: "connect-" + item.key,
      label: item.label,
      description: t("tasks.composer.prompt.notConnected"),
      status: t("tasks.composer.prompt.connect"),
      glyph: "plug",
      mark: { provider: item.provider, name: item.label },
      onSelect: search.onConnect,
    };
  }
  const chip = referenceChip(item, t);
  if (chip === null) return null;
  const already = unavailable.has(chip.key);
  return {
    id: chip.key,
    label: item.label,
    description: item.type === "mcp.connection"
      ? undefined
      : item.title ?? undefined,
    meta: item.kind === "repository" || item.type === "mcp.connection" ||
        item.type === "linear.issue" || item.type === "jira.issue"
      ? undefined
      : repositoryOf(item.key),
    status: already
      ? t("tasks.composer.prompt.added")
      : full
      ? t("tasks.composer.prompt.full", { limit: MAX_TASK_REFERENCES })
      : undefined,
    glyph: chip.glyph,
    mark: {
      provider: item.provider,
      name: item.type === "mcp.connection"
        ? item.label
        : providerNameOf(item.type),
    },
    disabled: already || full,
    chip,
  };
}

export function referenceMenu(
  search: TagSearch,
  chips: readonly PromptChip[],
  linkedKey: string | null,
  query: string,
  t: Translator,
): PromptMenu {
  const unavailable = new Set(chips.map((chip) => chip.key));
  if (linkedKey !== null) unavailable.add(linkedKey);
  const full = chips.length >= MAX_TASK_REFERENCES;
  const groups = (search.results?.groups ?? []).flatMap((group) => {
    if (!(group.kind in GROUP_LABELS)) return [];
    const items = group.items.flatMap((item) => {
      const row = rowOf(item, unavailable, full, search, t);
      return row === null ? [] : [row];
    });
    return items.length === 0 ? [] : [{
      label: t(GROUP_LABELS[group.kind as keyof typeof GROUP_LABELS]),
      items,
    }];
  });
  return {
    heading: t("tasks.composer.prompt.tagHeading"),
    listLabel: t("tasks.composer.prompt.tags"),
    groups,
    empty: search.failed
      ? t("tasks.composer.prompt.tagFailed")
      : search.results === undefined
      ? t("tasks.composer.prompt.tagSearching")
      : t("tasks.composer.prompt.tagEmpty", { query }),
    busy: search.pending,
    keys: t("tasks.composer.prompt.keys"),
  };
}
