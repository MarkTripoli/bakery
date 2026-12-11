import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import * as UI from "@bakery/ui";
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
      <UI.Button
        data-testid="org-rules-add"
        onClick={() => setAdding(true)}
        type="button"
        variant={drafts.count > 0 ? "secondary" : "primary"}
      >
        {translate("settings.repositoryRules.add")}
      </UI.Button>
    )
    : (
      <UI.Stack gap="tight">
        <UI.Button
          aria-describedby="org-rules-add-none"
          data-testid="org-rules-add"
          disabled
          type="button"
          variant="secondary"
        >
          {translate("settings.repositoryRules.add")}
        </UI.Button>
        <UI.Text id="org-rules-add-none" variant="caption">
          {translate("settings.repositoryRules.add.none")}
        </UI.Text>
      </UI.Stack>
    );
  const currentText = data && data.revision > 0
    ? (
      <UI.Text
        data-testid="org-rules-current"
        variant={phone ? "caption" : "muted"}
      >
        {translate("settings.repositoryRules.current", {
          revision: data.revision,
          published: data.createdAt
            ? when.format(new Date(data.createdAt))
            : "",
        })}
      </UI.Text>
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
        <UI.Panel>
          <LoadingRows
            data-testid="org-rules-loading"
            label={translate("settings.repositoryRules.loading")}
            rows={5}
          />
        </UI.Panel>
      </LoadingArea>
    )
    : refusal
    ? (
      <UI.Panel data-testid="org-rules-forbidden">
        <UI.EmptyState
          layout="centered"
          title={translate("settings.repositoryRules.forbidden")}
          variant="filtered"
        />
      </UI.Panel>
    )
    : waiting && rules.isError
    ? (
      <UI.Panel data-testid="org-rules-error">
        <LoadFailed
          action={
            <UI.Button
              loading={rules.isFetching}
              onClick={() => void rules.refetch()}
              type="button"
              variant="secondary"
            >
              {translate("core.actions.retry")}
            </UI.Button>
          }
          error={rules.error}
          layout="centered"
          title={translate("settings.repositoryRules.loadError")}
        />
      </UI.Panel>
    )
    : data && shown.length === 0
    ? (
      <UI.Panel data-testid="org-rules-empty">
        <UI.EmptyState
          action={addButton}
          description={translate("settings.repositoryRules.empty.description")}
          layout="centered"
          title={translate("settings.repositoryRules.empty.title")}
        />
      </UI.Panel>
    )
    : data
    ? (
      <>
        {phone
          ? (
            <UI.Disclosure
              summary={translate("settings.repositoryRules.help.phoneSummary")}
            >
              <UI.Stack gap="compact">
                <UI.Text>
                  {translate("repository.rules.column.enforcement.help")}
                </UI.Text>
                <UI.Text>
                  {translate("settings.repositoryRules.help.access")}
                </UI.Text>
              </UI.Stack>
            </UI.Disclosure>
          )
          : null}
        {phone ? currentText : null}
        <UI.Panel padding="flush">
          <UI.PanelHead
            action={phone ? undefined : currentText}
            divided
            title={translate("settings.repositoryRules.table.caption")}
          />
          <RulesPanel
            changed={changedKeys}
            onEdit={openEditor}
            phone={phone}
            published={publishedBy}
            rows={shown}
          />
        </UI.Panel>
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
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            { label: translate("shell.states.settingsTitle") },
            { label: translate("shell.navigation.repositoryRules") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="org-repository-rules" variant="wide">
        <UI.PageHeader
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
            <UI.AlertBanner onDismiss={() => setPublished(null)} tone="success">
              {translate("settings.repositoryRules.publish.done", {
                revision: published,
              })}
            </UI.AlertBanner>
          )
          : null}
        {drafts.draft && drafts.draft.staleRevision !== null
          ? (
            <UI.AlertBanner
              data-testid="org-rules-stale"
              onDismiss={drafts.conflicts.length === 0
                ? () => drafts.acknowledge()
                : undefined}
              tone="warning"
            >
              <UI.Stack gap="tight">
                <UI.Text variant="strong">
                  {translate("settings.repositoryRules.stale.title", {
                    revision: drafts.draft.staleRevision,
                  })}
                </UI.Text>
                <UI.Text>
                  {translate("settings.repositoryRules.stale.body")}
                </UI.Text>
              </UI.Stack>
            </UI.AlertBanner>
          )
          : null}
        {drafts.draft && drafts.conflicts.length > 0
          ? (
            <UI.Stack data-testid="org-rules-conflicts">
              {drafts.conflicts.map((key) => {
                const mine = drafts.draft?.edited[key];
                const theirs = publishedBy.get(key);
                const name = translate(RULE_NAME[key]);
                const revision = drafts.draft?.baseRevision ?? 0;
                return (
                  <UI.AccessCard
                    data-conflict-key={key}
                    key={key}
                    title={name}
                    trailing={
                      <UI.Badge>
                        {translate("settings.repositoryRules.stale.badge", {
                          revision,
                        })}
                      </UI.Badge>
                    }
                  >
                    {mine && theirs
                      ? (
                        <UI.DescriptionList>
                          <UI.DescriptionItem
                            description={describe(mine)}
                            title={translate(
                              "settings.repositoryRules.stale.mine",
                            )}
                          />
                          <UI.DescriptionItem
                            description={describe(theirs)}
                            title={translate(
                              "settings.repositoryRules.stale.theirs",
                              { revision },
                            )}
                          />
                        </UI.DescriptionList>
                      )
                      : null}
                    <UI.Inline variant="end">
                      <UI.Button
                        aria-label={translate(
                          "settings.repositoryRules.stale.useTheirs.named",
                          { revision, rule: name },
                        )}
                        onClick={() => {
                          drafts.resolve(key, "theirs");
                          focusAfterPaint(() => nextAfterConflict(key));
                        }}
                        type="button"
                        variant="secondary"
                      >
                        {translate("settings.repositoryRules.stale.useTheirs", {
                          revision,
                        })}
                      </UI.Button>
                      <UI.Button
                        aria-label={translate(
                          "settings.repositoryRules.stale.keepMine.named",
                          { rule: name },
                        )}
                        onClick={() => {
                          drafts.resolve(key, "mine");
                          focusAfterPaint(() => nextAfterConflict(key));
                        }}
                        type="button"
                        variant="secondary"
                      >
                        {translate("settings.repositoryRules.stale.keepMine")}
                      </UI.Button>
                    </UI.Inline>
                  </UI.AccessCard>
                );
              })}
            </UI.Stack>
          )
          : null}
        {pageBody}
        {drafts.count > 0 && drafts.draft
          ? (
            <UI.DraftBar
              detail={drafts.conflicts.length > 0
                ? translate("settings.repositoryRules.draft.blocked", {
                  count: drafts.conflicts.length,
                })
                : translate("settings.repositoryRules.draft.basis", {
                  revision: drafts.draft.baseRevision,
                })}
              primaryAction={
                <UI.Button
                  data-testid="org-rules-review"
                  disabled={drafts.conflicts.length > 0}
                  onClick={() => setReviewing(true)}
                  type="button"
                >
                  {translate("settings.repositoryRules.draft.review")}
                </UI.Button>
              }
              secondaryAction={
                <UI.Button
                  onClick={() => setDiscarding(true)}
                  type="button"
                  variant="secondary"
                >
                  {translate("settings.repositoryRules.draft.discard")}
                </UI.Button>
              }
              summary={translate("settings.repositoryRules.draft.summary", {
                count: drafts.count,
              })}
            />
          )
          : null}
        {drafts.draft
          ? (
            <ReviewPublishDialog
              baseRevision={drafts.draft.baseRevision}
              entries={drafts.entries}
              onOpenChange={setReviewing}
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
          onClose={() => setAdding(false)}
          onSelect={(key) => {
            setAdding(false);
            openEditor(key);
          }}
          open={adding}
        />
        <UI.AlertDialog
          cancelAction={
            <UI.Button
              onClick={() => setDiscarding(false)}
              type="button"
              variant="secondary"
            >
              {translate("settings.repositoryRules.draft.keepEditing")}
            </UI.Button>
          }
          confirmAction={
            <UI.Button
              onClick={() => {
                drafts.discard();
                setDiscarding(false);
                focusAfterPaint(pageHeading);
              }}
              type="button"
              variant="destructive"
            >
              {translate("settings.repositoryRules.draft.discardConfirm")}
            </UI.Button>
          }
          onOpenChange={(open) => !open && setDiscarding(false)}
          open={discarding}
          title={translate("settings.repositoryRules.draft.discardTitle", {
            count: drafts.count,
          })}
          variant="destructive"
        >
          <UI.Text>
            {translate("settings.repositoryRules.draft.discardBody")}
          </UI.Text>
        </UI.AlertDialog>
        <LeaveGuard count={drafts.count} discard={drafts.discard} />
      </UI.SettingsContent>
    </>
  );
}
