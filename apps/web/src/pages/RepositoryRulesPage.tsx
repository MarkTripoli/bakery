import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { MessageKey } from "@bakery/i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineLink } from "@/components/ui/inline-link";
import { NothingHereState } from "@/components/states";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { Loader2Icon } from "lucide-react";
import {
  DataTable,
  ExpandableText,
  StackedRow,
} from "@/components/ui/data-table";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import type { RepositoryEffectiveRulesResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  repositoryEffectiveRulesQueryOptions,
  repositoryQueryOptions,
} from "../api/query.ts";
import { failureStatus } from "../app/async-state.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  enforcementOf,
  RULE_KEYS,
  RULE_NAME,
  type RuleEntry,
  summarize,
} from "./repository-rules/presentation.ts";
import { useRulesScope } from "./repository-rules/use-rules-scope.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { RepositoryFrame } from "./projects/RepositoryFrame.tsx";
import { RuleHelpTip } from "./repository-rules/RulesPanel.tsx";

type Effective = RepositoryEffectiveRulesResponse;
type EffectiveEntry = Effective["entries"][number];
type Provenance = EffectiveEntry["provenance"];

/** How many characters of the fingerprint the page shows; the full value is the title. */
const FINGERPRINT_CHARS = 8;
const ORGANIZATION_RULES_PATH = "/settings/organization/repository-rules";
const PROJECTS_PATH = "/projects";

const SOURCE_LABEL: Readonly<Record<Provenance, MessageKey>> = {
  inherited: "repository.rules.source.inherited",
  locked_by_organization: "repository.rules.source.locked",
  repository_override: "repository.rules.source.override",
  repository_only: "repository.rules.source.repositoryOnly",
};

/** One rule as the page shows it: the entry, where it came from and what could check it. */
type Row = {
  readonly entry: RuleEntry;
  readonly provenance: Provenance;
  /** A saved override that a lock switched off. */
  readonly overrideInactive: boolean;
  /** No working check can verify this rule, though it is switched on. */
  readonly checkUnavailable: boolean;
};

/**
 * The rows in the usual rule order. The summary and enforcement helpers read
 * the organization's entry shape, so an effective entry is shown through it:
 * what a repository may not override is exactly what the organization locked.
 */
function rowsOf(data: Effective): Row[] {
  const unavailable = new Set<string>(data.checkers.unavailableRuleKeys);
  const inactive = new Set<string>(
    data.supersededOverrides.map((superseded) => superseded.ruleKey),
  );
  return RULE_KEYS.flatMap((key) => {
    const effective = data.entries.find((entry) => entry.ruleKey === key);
    if (!effective) return [];
    const entry = {
      ...effective,
      locked: effective.provenance === "locked_by_organization",
    } as RuleEntry;
    return [{
      entry,
      provenance: effective.provenance,
      overrideInactive: effective.provenance === "locked_by_organization" &&
        inactive.has(key),
      checkUnavailable: effective.enabled && unavailable.has(key),
    }];
  });
}

function isMissingRead(error: unknown): boolean {
  return failureStatus(error) === 404;
}

/**
 * `/projects/repositories/$repositoryId/rules`: the rules in force for one
 * repository, rule by rule, who set each one, and whether anything blocks
 * delivery. Read only. The server decides who may read it (Developer access)
 * and every value on the page; nothing here is policy of its own.
 */
export function RepositoryRulesPage(
  { repositoryId }: { repositoryId: string },
) {
  const api = useBakeryApi();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const navigate = useNavigate();
  const { scope, waiting } = useRulesScope();
  const [copyResult, setCopyResult] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const copied = copyResult === "copied";
  // The result is announced and then forgotten, so the label returns to "Copy".
  useEffect(() => {
    // A refused copy stays, with the whole value to select, until the next copy works.
    if (copyResult !== "copied") return;
    const timer = globalThis.setTimeout(() => setCopyResult("idle"), 2500);
    return () => globalThis.clearTimeout(timer);
  }, [copyResult]);

  const rules = useQuery(
    repositoryEffectiveRulesQueryOptions(api, scope, repositoryId),
  );
  const repository = useQuery(repositoryQueryOptions(api, scope, repositoryId));
  const refuses = useAccessRefusal();
  const noAccess = (rules.isError && refuses(rules.error)) ||
    (repository.isError && refuses(repository.error));
  const refused = noAccess ||
    (rules.isError && isMissingRead(rules.error)) ||
    (repository.isError && isMissingRead(repository.error));
  const data = rules.isSuccess ? rules.data : undefined;
  const rows = data ? rowsOf(data) : [];
  const counts = {
    locked: rows.filter((row) => row.provenance === "locked_by_organization")
      .length,
    defaults: rows.filter((row) => row.provenance === "inherited").length,
    own: rows.filter((row) => row.provenance === "repository_override").length,
    only: rows.filter((row) => row.provenance === "repository_only").length,
  };

  const copyFingerprint = async () => {
    try {
      await navigator.clipboard.writeText(data?.digest ?? "");
      setCopyResult("copied");
    } catch {
      setCopyResult("failed");
    }
  };
  const link = (
    path: string,
    label: string,
    variant?: "button" | "sentence",
  ) => {
    const anchor = (
      <a
        href={path}
        onClick={(event) => {
          event.preventDefault();
          void navigate({ to: path });
        }}
      >
        {label}
      </a>
    );
    return variant === "button"
      ? (
        <Button asChild variant="outline">
          {anchor}
        </Button>
      )
      : (
        <InlineLink
          href={path}
          onClick={(event) => {
            event.preventDefault();
            void navigate({ to: path });
          }}
        >
          {label}
        </InlineLink>
      );
  };
  const organizationRulesLink = link(
    ORGANIZATION_RULES_PATH,
    translate("repository.rules.viewOrganization"),
    "button",
  );

  const enforcementHelp = (
    <RuleHelpTip
      label={translate("repository.rules.help.enforcement")}
    >
      {translate("repository.rules.column.enforcement.help")}
    </RuleHelpTip>
  );
  const sourceHelp = (
    <RuleHelpTip
      label={translate("repository.rules.help.source")}
    >
      {translate("repository.rules.column.source.help")}
    </RuleHelpTip>
  );

  const sourceBadge = (row: Row) => (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">
          {translate(SOURCE_LABEL[row.provenance])}
        </Badge>
      </div>
      {row.overrideInactive
        ? (
          <p className="text-sm text-muted-foreground">
            {translate("repository.rules.supersededNote")}
          </p>
        )
        : null}
    </div>
  );
  /** No working check: a pill that is red when it blocks delivery, and for that case the next step in words. */
  const checkWarning = (row: Row) =>
    row.checkUnavailable
      ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              className={row.entry.mode === "require"
                ? undefined
                : "bg-amber-500/10 text-amber-900 dark:text-amber-200"}
              variant={row.entry.mode === "require"
                ? "destructive"
                : "secondary"}
            >
              {translate("repository.rules.check.unavailable")}
            </Badge>
          </div>
          {row.entry.mode === "require"
            ? (
              <p className="text-sm text-muted-foreground">
                {translate("repository.rules.check.blocks")}
              </p>
            )
            : null}
        </>
      )
      : null;
  const enforcement = (row: Row) => (
    <div className="flex flex-col gap-1">
      <span>{translate(enforcementOf(row.entry))}</span>
      {checkWarning(row)}
    </div>
  );

  const checks = data?.checkers;
  const protectionReason = data?.providerProtection.reason === "not_checked"
    ? "repository.rules.protection.notChecked"
    : data?.providerProtection.reason === "provider_not_connected"
    ? "repository.rules.protection.notConnected"
    : null;
  const summary = data
    ? data.organizationRevision === 0 && counts.own + counts.only === 0
      ? translate("repository.rules.summary.noOrganizationRules")
      : [
        translate("repository.rules.summary.counts", counts),
        counts.only > 0
          ? translate("repository.rules.summary.repositoryOnly", {
            count: counts.only,
          })
          : null,
      ].filter(Boolean).join(" ").replaceAll(" · ", "\u00a0· ")
    : "";
  const shortFingerprint = data
    ? (
      <code
        className="font-mono text-xs"
        data-slot="data-text"
        data-testid="repository-rules-digest"
        title={data.digest}
      >
        {data.digest.slice(0, FINGERPRINT_CHARS)}
      </code>
    )
    : null;
  const version = (value: number | null) =>
    value && value > 0
      ? String(value)
      : translate("repository.rules.details.none");

  return (
    <>
      <RepositoryFrame
        repositoryId={repositoryId}
        tab="rules"
        testId="repository-rules"
      >
        {waiting && noAccess
          ? (
            <NoAccess
              page={translate("repository.rules.breadcrumb.projects")}
            />
          )
          : null}
        {waiting && refused && !noAccess
          ? (
            <div data-testid="repository-rules-unavailable">
              <ArtifactNotice
                action={link(
                  PROJECTS_PATH,
                  translate("repository.rules.unavailable.back"),
                )}
                tone="information"
              >
                {translate("repository.rules.unavailable")}
              </ArtifactNotice>
            </div>
          )
          : null}
        {waiting && !refused && rules.isPending
          ? (
            <LoadingArea page>
              <div
                aria-busy="true"
                aria-label={translate("repository.rules.loading")}
                data-testid="repository-rules-loading"
                role="status"
              >
                <div className="flex flex-col gap-2">
                  {[0, 1, 2, 3, 4].map((row) => (
                    <Skeleton className="h-10 w-full" key={row} />
                  ))}
                </div>
              </div>
            </LoadingArea>
          )
          : null}
        {waiting && rules.isError && !refused
          ? (
            <LoadFailed
              data-span="column"
              error={rules.error}
              action={
                <Button
                  aria-busy={rules.isFetching || undefined}
                  disabled={rules.isFetching}
                  onClick={() => void rules.refetch()}
                  type="button"
                  variant="outline"
                >
                  {rules.isFetching
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("core.actions.retry")}
                </Button>
              }
              description={translate("repository.rules.error.body")}
              title={translate("repository.rules.loadError")}
            />
          )
          : null}
        {data && rows.length === 0
          ? (
            <NothingHereState
              description={
                <>
                  {translate("repository.rules.empty.description")}{" "}
                  {organizationRulesLink}
                </>
              }
              title={translate("repository.rules.empty.title")}
            />
          )
          : null}
        {data && rows.length > 0
          ? (
            <div className="flex flex-col gap-6">
              <p className="text-sm" data-testid="repository-rules-summary">
                {summary}
              </p>
              <section className="rounded-lg border bg-card **:data-[slot=data-table]:rounded-none **:data-[slot=data-table]:border-0">
                <header className="border-b p-4">
                  <h2 className="text-base font-medium">
                    {translate("repository.rules.list.title")}
                  </h2>
                </header>
                {phone
                  ? (
                    <>
                      <div
                        aria-label={translate("repository.rules.table.caption")}
                        role="list"
                      >
                        {rows.map((row) => (
                          <div key={row.entry.ruleKey} role="listitem">
                            <StackedRow
                              status={
                                <div className="flex shrink-0 items-center gap-2">
                                  <Badge variant="secondary">
                                    {translate(SOURCE_LABEL[row.provenance])}
                                  </Badge>
                                  {sourceHelp}
                                </div>
                              }
                              title={translate(RULE_NAME[row.entry.ruleKey])}
                            >
                              <ExpandableText
                                hideControlLabel={translate(
                                  "repository.rules.summary.hide.named",
                                  {
                                    rule: translate(
                                      RULE_NAME[row.entry.ruleKey],
                                    ),
                                  },
                                )}
                                hideLabel={translate("core.actions.showLess")}
                                showControlLabel={translate(
                                  "repository.rules.summary.show.named",
                                  {
                                    rule: translate(
                                      RULE_NAME[row.entry.ruleKey],
                                    ),
                                  },
                                )}
                                showLabel={translate("core.actions.showAll")}
                              >
                                {summarize(row.entry, translate)}
                              </ExpandableText>
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm">
                                  {translate(enforcementOf(row.entry))}
                                </p>
                                {enforcementHelp}
                              </div>
                              {checkWarning(row)}
                              {row.overrideInactive
                                ? (
                                  <p className="text-sm text-muted-foreground">
                                    {translate(
                                      "repository.rules.supersededNote",
                                    )}
                                  </p>
                                )
                                : null}
                            </StackedRow>
                          </div>
                        ))}
                      </div>
                    </>
                  )
                  : (
                    <DataTable<Row>
                      caption={translate("repository.rules.table.caption")}
                      captionHidden
                      columns={[
                        {
                          id: "rule",
                          width: "50%",
                          header: translate("repository.rules.column.rule"),
                          cell: (row) => (
                            <div className="flex flex-col gap-1">
                              <p className="text-sm">
                                {translate(RULE_NAME[row.entry.ruleKey])}
                              </p>
                              <ExpandableText
                                hideControlLabel={translate(
                                  "repository.rules.summary.hide.named",
                                  {
                                    rule: translate(
                                      RULE_NAME[row.entry.ruleKey],
                                    ),
                                  },
                                )}
                                hideLabel={translate("core.actions.showLess")}
                                showControlLabel={translate(
                                  "repository.rules.summary.show.named",
                                  {
                                    rule: translate(
                                      RULE_NAME[row.entry.ruleKey],
                                    ),
                                  },
                                )}
                                showLabel={translate("core.actions.showAll")}
                              >
                                {summarize(row.entry, translate)}
                              </ExpandableText>
                            </div>
                          ),
                        },
                        {
                          id: "enforcement",
                          width: "25%",
                          header: (
                            <div className="flex flex-wrap items-center gap-2">
                              <span>
                                {translate(
                                  "repository.rules.column.enforcement",
                                )}
                              </span>
                              {enforcementHelp}
                            </div>
                          ),
                          cell: enforcement,
                        },
                        {
                          id: "source",
                          width: "25%",
                          header: (
                            <div className="flex flex-wrap items-center gap-2">
                              <span>
                                {translate("repository.rules.column.source")}
                              </span>
                              {sourceHelp}
                            </div>
                          ),
                          cell: sourceBadge,
                        },
                      ]}
                      emptyMessage={translate("repository.rules.empty.title")}
                      error={translate("repository.rules.loadError")}
                      getRowKey={(row) => row.entry.ruleKey}
                      rows={rows}
                      state="ready"
                      variant="table"
                    />
                  )}
              </section>
              <section
                className="flex flex-col gap-4 rounded-lg border bg-card p-4"
                data-testid="repository-rules-checks"
              >
                <h2 className="text-base font-medium">
                  {translate("repository.rules.checks.title")}
                </h2>
                <DescriptionList labels="quiet">
                  <DescriptionItem
                    action={checks?.state === "unavailable"
                      ? (
                        <Badge
                          className="h-auto max-w-32 text-right whitespace-normal bg-amber-500/10 text-(color:--status-amber)"
                          variant="secondary"
                        >
                          {translate("repository.rules.checks.unavailable", {
                            count: checks.unavailableRuleKeys.length,
                          })}
                        </Badge>
                      )
                      : checks?.state === "configured"
                      ? (
                        <Badge
                          className="h-auto max-w-32 text-right whitespace-normal bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
                          variant="secondary"
                        >
                          {translate("repository.rules.checks.configured")}
                        </Badge>
                      )
                      : (
                        <Badge
                          className="h-auto max-w-32 text-right whitespace-normal"
                          variant="secondary"
                        >
                          {translate("repository.rules.checks.notRequired")}
                        </Badge>
                      )}
                    title={translate("repository.rules.checks.bakery")}
                  />
                  <DescriptionItem
                    action={
                      <Badge
                        className="h-auto max-w-32 text-right whitespace-normal"
                        data-testid="repository-rules-protection"
                        variant="secondary"
                      >
                        {translate("repository.rules.protection.unknown")}
                      </Badge>
                    }
                    description={protectionReason
                      ? translate(protectionReason)
                      : undefined}
                    title={translate("repository.rules.protection.label")}
                  />
                </DescriptionList>
                {counts.locked > 0
                  ? (
                    <p
                      className="text-sm"
                      data-testid="repository-rules-locked-note"
                    >
                      {translate("repository.rules.locked.note")} {link(
                        ORGANIZATION_RULES_PATH,
                        translate("repository.rules.locked.link"),
                        "sentence",
                      )}.
                    </p>
                  )
                  : null}
              </section>
              <section
                className="flex flex-col gap-4 rounded-lg border bg-card p-4"
                data-testid="repository-rules-details"
              >
                <h2 className="text-base font-medium">
                  {translate("repository.rules.details.title")}
                </h2>
                <DescriptionList labels="quiet">
                  <DescriptionItem
                    action={
                      <p className="text-sm">
                        {version(data.organizationRevision)}
                      </p>
                    }
                    title={translate("repository.rules.details.organization")}
                  />
                  <DescriptionItem
                    action={
                      <p className="text-sm">{version(data.profileRevision)}</p>
                    }
                    title={translate("repository.rules.details.repository")}
                  />
                  <DescriptionItem
                    action={
                      <div className="flex flex-wrap items-center gap-2">
                        {copyResult === "failed" || phone
                          ? null
                          : shortFingerprint}
                        <Button
                          onClick={() => void copyFingerprint()}
                          type="button"
                          variant="outline"
                        >
                          {translate(
                            copied
                              ? "repository.rules.details.copied"
                              : "repository.rules.details.copy",
                          )}
                        </Button>
                      </div>
                    }
                    description={copyResult === "failed"
                      ? (
                        <div className="flex flex-col gap-1">
                          <p
                            className="text-sm text-(color:--status-red)"
                            role="alert"
                          >
                            {translate("repository.rules.details.copyFailed")}
                          </p>
                          <code
                            className="font-mono text-xs break-all"
                            data-slot="data-text"
                            data-testid="repository-rules-digest"
                          >
                            {data.digest}
                          </code>
                        </div>
                      )
                      : phone
                      ? shortFingerprint
                      : undefined}
                    title={
                      <>
                        <div className="sr-only" role="status">
                          {copyResult === "copied"
                            ? translate("repository.rules.details.copied")
                            : ""}
                        </div>
                        {translate("repository.rules.details.fingerprint")}
                        <RuleHelpTip
                          label={translate("repository.rules.help.fingerprint")}
                        >
                          {translate(
                            data?.hasFixedPolicy === false
                              ? "repository.rules.details.fingerprint.helpNoChecks"
                              : "repository.rules.details.fingerprint.help",
                          )}
                        </RuleHelpTip>
                      </>
                    }
                  />
                </DescriptionList>
              </section>
            </div>
          )
          : null}
      </RepositoryFrame>
    </>
  );
}
