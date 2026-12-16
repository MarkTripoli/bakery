import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import { NoAccessState, NothingHereState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { cn } from "@/lib/utils";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  organizationRepositoryRulesQueryOptions,
  organizationRepositoryRuleVersionsQueryOptions,
} from "../api/query.ts";
import { failureStatus, isForbiddenFailure } from "../app/async-state.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingRows } from "../shell/loading-rows.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { AddRuleDialog } from "./repository-rules/AddRuleDialog.tsx";
import { useRulesDraft } from "./repository-rules/draft.ts";
import {
  focusAfterPaint,
  nextAfterConflict,
  pageHeading,
} from "./repository-rules/focus.ts";
import { HistoryPanel } from "./repository-rules/HistoryPanel.tsx";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import {
  accessOf,
  enforcementOf,
  RULE_KEYS,
  RULE_NAME,
  type RuleEntry,
  summarize,
} from "./repository-rules/presentation.ts";
import { ReviewPublishDialog } from "./repository-rules/ReviewPublishDialog.tsx";
import { RulesPanel } from "./repository-rules/RulesPanel.tsx";
import { useRulesScope } from "./repository-rules/use-rules-scope.ts";
import {
  LoadFailed,
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

function isRefusedRead(error: unknown): boolean {
  return isForbiddenFailure(error) || failureStatus(error) === 404;
}

export function OrganizationRepositoryRulesPage() {
  const api = useBakeryApi();
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const { organizationId, scope: rulesScope, waiting } = useRulesScope();
  const offline = useOffline();

  const rules = useQuery(
    organizationRepositoryRulesQueryOptions(api, rulesScope),
  );
  const forbidden = rules.isError && isRefusedRead(rules.error);
  const versions = useInfiniteQuery({
    ...organizationRepositoryRuleVersionsQueryOptions(api, rulesScope),
    enabled: organizationId !== null && rules.isSuccess,
  });

  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const data = rules.isSuccess ? rules.data : undefined;
  const navigate = useNavigate();
  const drafts = useRulesDraft(rulesScope, data?.revision, data?.entries);
  const [discarding, setDiscarding] = useState(false);
  const [adding, setAdding] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [published, setPublished] = useState<number | null>(null);
  useEffect(() => {
    if (published === null) return;
    const heading = document.querySelector<HTMLElement>(
      '[data-testid="org-repository-rules"] h1',
    );
    heading?.setAttribute("tabindex", "-1");
    heading?.focus();
  }, [published]);
  useEffect(() => {
    if (data && drafts.draft && drafts.draft.baseRevision !== data.revision) {
      drafts.rebase(data.revision, data.entries);
    }
  }, [data?.revision, drafts.draft?.baseRevision]);
  const staleRevision = drafts.draft?.staleRevision ?? null;
  useEffect(() => {
    if (staleRevision === null) return;
    const notice = document.querySelector<HTMLElement>(
      '[data-testid="org-rules-stale"]',
    );
    notice?.setAttribute("tabindex", "-1");
    notice?.focus();
  }, [staleRevision]);
  const shown = data ? drafts.entries : [];
  const changedKeys = new Set<string>(drafts.changed);
  const publishedBy = new Map(
    (data?.entries ?? []).map((entry) => [entry.ruleKey, entry]),
  );
  const missing = RULE_KEYS.filter((key) =>
    !shown.some((entry) => entry.ruleKey === key)
  );
  const openEditor = (ruleKey: string) =>
    void navigate({
      to: "/settings/organization/repository-rules/$ruleKey",
      params: { ruleKey },
    });
  const describe = (entry: RuleEntry) =>
    [
      translate(enforcementOf(entry)),
      translate(accessOf(entry)),
      summarize(entry, translate),
    ].join(" · ");
  const addButton = !data ? null : missing.length > 0
    ? (
      <Button
        data-testid="org-rules-add"
        onClick={() => setAdding(true)}
        type="button"
        variant={drafts.count > 0 ? "outline" : "default"}
      >
        {translate("settings.repositoryRules.add")}
      </Button>
    )
    : (
      <div className="flex flex-col gap-1">
        <Button
          aria-describedby="org-rules-add-none"
          data-testid="org-rules-add"
          disabled
          type="button"
          variant="outline"
        >
          {translate("settings.repositoryRules.add")}
        </Button>
        <p className="text-xs text-muted-foreground" id="org-rules-add-none">
          {translate("settings.repositoryRules.add.none")}
        </p>
      </div>
    );
  const currentText = data && data.revision > 0
    ? (
      <p
        className={cn(
          "text-muted-foreground",
          phone ? "text-xs" : "text-sm",
        )}
        data-testid="org-rules-current"
      >
        {translate("settings.repositoryRules.current", {
          revision: data.revision,
          published: data.createdAt
            ? when.format(new Date(data.createdAt))
            : "",
        })}
      </p>
    )
    : null;
  const refusal = waiting && forbidden;
  const history = versions.data?.pages.flatMap((page) => page.items) ?? [];
  const loadMoreHistory = async () => {
    const before = history.length;
    const result = await versions.fetchNextPage();
    focusAfterPaint(() => {
      if (result.isError) {
        return document.querySelector<HTMLElement>(
          '[data-testid="org-rules-history-retry"]',
        );
      }
      if (result.hasNextPage) {
        return document.querySelector<HTMLElement>(
          '[data-testid="org-rules-history-more"]',
        );
      }
      return document.querySelector<HTMLElement>(
        '[data-testid="org-rules-history-rows"]',
      )?.querySelectorAll<HTMLElement>('tbody tr, [role="listitem"]')[before];
    });
  };
  const pageBody = offline && organizationId !== null && rules.isPending
    ? <OfflineRead page />
    : waiting && rules.isPending
    ? (
      <LoadingArea page>
        <div className="rounded-lg border bg-card p-4">
          <LoadingRows
            data-testid="org-rules-loading"
            label={translate("settings.repositoryRules.loading")}
            rows={5}
          />
        </div>
      </LoadingArea>
    )
    : refusal
    ? (
      <NoAccessState
        data-testid="org-rules-forbidden"
        size="panel"
        title={translate("settings.repositoryRules.forbidden")}
      />
    )
    : waiting && rules.isError
    ? (
      <div className="rounded-lg border bg-card" data-testid="org-rules-error">
        <LoadFailed
          action={
            <Button
              onClick={() => void rules.refetch()}
              aria-busy={rules.isFetching || undefined}
              disabled={rules.isFetching}
              type="button"
              variant="outline"
            >
              {rules.isFetching
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {translate("core.actions.retry")}
            </Button>
          }
          error={rules.error}
          title={translate("settings.repositoryRules.loadError")}
        />
      </div>
    )
    : data && shown.length === 0
    ? (
      <NothingHereState
        data-testid="org-rules-empty"
        description={
          <span className="flex flex-col items-center gap-4">
            <span>
              {translate("settings.repositoryRules.empty.description")}
            </span>
            {addButton}
          </span>
        }
        size="panel"
        title={translate("settings.repositoryRules.empty.title")}
      />
    )
    : data
    ? (
      <>
        {phone
          ? (
            <details className="rounded-lg border bg-card px-4 py-2">
              <summary className="cursor-pointer py-1 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11">
                {translate("settings.repositoryRules.help.phoneSummary")}
              </summary>
              <div className="flex flex-col gap-2">
                <p className="text-sm">
                  {translate("repository.rules.column.enforcement.help")}
                </p>
                <p className="text-sm">
                  {translate("settings.repositoryRules.help.access")}
                </p>
              </div>
            </details>
          )
          : null}
        {phone ? currentText : null}
        <section className="rounded-lg border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="text-base font-medium">
              {translate("settings.repositoryRules.table.caption")}
            </h2>
            {phone ? null : currentText}
          </div>
          <RulesPanel
            changed={changedKeys}
            onEdit={openEditor}
            phone={phone}
            published={publishedBy}
            rows={shown}
          />
        </section>
        {data.revision > 0
          ? (
            <HistoryPanel
              fetching={versions.isFetching}
              fetchingNext={versions.isFetchingNextPage}
              firstReadFailed={versions.isError && !versions.data}
              hasNext={versions.hasNextPage}
              moreFailed={versions.isFetchNextPageError}
              offline={offline}
              onMore={() => void loadMoreHistory()}
              onRetry={() => void versions.refetch()}
              pending={versions.isPending}
              phone={phone}
              rows={history}
            />
          )
          : null}
      </>
    )
    : null;

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            { label: translate("shell.states.settingsTitle") },
            { label: translate("shell.navigation.repositoryRules") },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="org-repository-rules" variant="wide">
        <PageHeader
          actions={shown.length > 0 ? addButton : undefined}
          description={translate("settings.repositoryRules.description")}
          flush
          heroActions
          subtitle={translate("settings.repositoryRules.guide")}
          title={translate("settings.repositoryRules.title")}
          variant="list"
        />
        {published !== null
          ? (
            <ArtifactNotice onDismiss={() => setPublished(null)} tone="success">
              {translate("settings.repositoryRules.publish.done", {
                revision: published,
              })}
            </ArtifactNotice>
          )
          : null}
        {drafts.draft && drafts.draft.staleRevision !== null
          ? (
            <div data-testid="org-rules-stale">
              <ArtifactNotice
                onDismiss={drafts.conflicts.length === 0
                  ? () => drafts.acknowledge()
                  : undefined}
                tone="warning"
              >
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-medium">
                    {translate("settings.repositoryRules.stale.title", {
                      revision: drafts.draft.staleRevision,
                    })}
                  </p>
                  <p className="text-sm">
                    {translate("settings.repositoryRules.stale.body")}
                  </p>
                </div>
              </ArtifactNotice>
            </div>
          )
          : null}
        {drafts.draft && drafts.conflicts.length > 0
          ? (
            <div
              className="flex flex-col gap-4"
              data-testid="org-rules-conflicts"
            >
              {drafts.conflicts.map((key) => {
                const mine = drafts.draft?.edited[key];
                const theirs = publishedBy.get(key);
                const name = translate(RULE_NAME[key]);
                const revision = drafts.draft?.baseRevision ?? 0;
                return (
                  <div
                    className="flex flex-col gap-3 rounded-lg border bg-card p-4"
                    data-conflict-key={key}
                    key={key}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium">{name}</span>
                      <Badge variant="secondary">
                        {translate("settings.repositoryRules.stale.badge", {
                          revision,
                        })}
                      </Badge>
                    </div>
                    {mine && theirs
                      ? (
                        <DescriptionList>
                          <DescriptionItem
                            description={describe(mine)}
                            title={translate(
                              "settings.repositoryRules.stale.mine",
                            )}
                          />
                          <DescriptionItem
                            description={describe(theirs)}
                            title={translate(
                              "settings.repositoryRules.stale.theirs",
                              { revision },
                            )}
                          />
                        </DescriptionList>
                      )
                      : null}
                    <div className="flex flex-wrap items-center gap-2 justify-end">
                      <Button
                        aria-label={translate(
                          "settings.repositoryRules.stale.useTheirs.named",
                          { revision, rule: name },
                        )}
                        onClick={() => {
                          drafts.resolve(key, "theirs");
                          focusAfterPaint(() => nextAfterConflict(key));
                        }}
                        type="button"
                        variant="outline"
                      >
                        {translate("settings.repositoryRules.stale.useTheirs", {
                          revision,
                        })}
                      </Button>
                      <Button
                        aria-label={translate(
                          "settings.repositoryRules.stale.keepMine.named",
                          { rule: name },
                        )}
                        onClick={() => {
                          drafts.resolve(key, "mine");
                          focusAfterPaint(() => nextAfterConflict(key));
                        }}
                        type="button"
                        variant="outline"
                      >
                        {translate("settings.repositoryRules.stale.keepMine")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
          : null}
        {pageBody}
        {drafts.count > 0 && drafts.draft
          ? (
            <div
              className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3 shadow-lg"
              data-slot="draft-bar"
            >
              <div
                aria-live="polite"
                className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5"
                role="status"
              >
                <span className="text-sm font-medium">
                  {translate("settings.repositoryRules.draft.summary", {
                    count: drafts.count,
                  })}
                </span>
                <span className="text-xs text-muted-foreground">
                  {drafts.conflicts.length > 0
                    ? translate("settings.repositoryRules.draft.blocked", {
                      count: drafts.conflicts.length,
                    })
                    : translate("settings.repositoryRules.draft.basis", {
                      revision: drafts.draft.baseRevision,
                    })}
                </span>
              </div>
              <div className="grid flex-[1_1_auto] grid-cols-2 gap-2 sm:flex sm:flex-none sm:justify-end">
                <Button
                  onClick={() => setDiscarding(true)}
                  type="button"
                  variant="outline"
                >
                  {translate("settings.repositoryRules.draft.discard")}
                </Button>
                <Button
                  data-testid="org-rules-review"
                  disabled={drafts.conflicts.length > 0}
                  onClick={() => setReviewing(true)}
                  type="button"
                >
                  {translate("settings.repositoryRules.draft.review")}
                </Button>
              </div>
            </div>
          )
          : null}
        {drafts.draft
          ? (
            <ReviewPublishDialog
              baseRevision={drafts.draft.baseRevision}
              entries={drafts.entries}
              onOpenChange={(next) => {
                setReviewing(next);
                if (!next) {
                  focusAfterPaint(() =>
                    document.querySelector<HTMLElement>(
                      '[data-testid="org-rules-review"]',
                    )
                  );
                }
              }}
              onStale={() => setReviewing(false)}
              onPublished={(revision) => {
                setReviewing(false);
                drafts.discard();
                setPublished(revision);
              }}
              open={reviewing}
              scope={rulesScope}
            />
          )
          : null}
        <AddRuleDialog
          missing={missing}
          onClose={() => {
            setAdding(false);
            focusAfterPaint(() =>
              document.querySelector<HTMLElement>(
                '[data-testid="org-rules-add"]',
              )
            );
          }}
          onSelect={(key) => {
            setAdding(false);
            openEditor(key);
          }}
          open={adding}
        />
        <ArtifactAlertDialog
          cancelAction={
            <Button
              onClick={() => setDiscarding(false)}
              type="button"
              variant="outline"
            >
              {translate("settings.repositoryRules.draft.keepEditing")}
            </Button>
          }
          confirmAction={
            <Button
              onClick={() => {
                drafts.discard();
                setDiscarding(false);
                focusAfterPaint(pageHeading);
              }}
              type="button"
              variant="destructive"
            >
              {translate("settings.repositoryRules.draft.discardConfirm")}
            </Button>
          }
          onOpenChange={(open) => !open && setDiscarding(false)}
          open={discarding}
          title={translate("settings.repositoryRules.draft.discardTitle", {
            count: drafts.count,
          })}
        >
          <p className="text-sm">
            {translate("settings.repositoryRules.draft.discardBody")}
          </p>
        </ArtifactAlertDialog>
        <LeaveGuard count={drafts.count} discard={drafts.discard} />
      </SettingsContent>
    </>
  );
}
