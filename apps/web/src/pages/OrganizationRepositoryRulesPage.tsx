import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import {
  organizationRepositoryRulesQueryOptions,
  organizationRepositoryRuleVersionsQueryOptions,
} from "../api/query.ts";
import { failureStatus, isForbiddenFailure } from "../app/async-state.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import {
  accessOf,
  enforcementOf,
  RULE_KEYS,
  RULE_NAME,
  type RuleEntry,
  summarize,
} from "./repository-rules/presentation.ts";
import { useRulesDraft } from "./repository-rules/draft.ts";
import {
  focusAfterPaint,
  nextAfterConflict,
  pageHeading,
} from "./repository-rules/focus.ts";
import { LeaveGuard } from "./repository-rules/leave-guard.tsx";
import { ReviewPublishDialog } from "./repository-rules/ReviewPublishDialog.tsx";
import { useRulesScope } from "./repository-rules/use-rules-scope.ts";
import {
  LoadFailed,
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

/**
 * An organization read the server refuses. Besides 403, the server answers a
 * person who may not read an organization's rules with the same 404 it gives a
 * foreign or unknown organization, so that nothing can be probed.
 */
function isRefusedRead(error: unknown): boolean {
  return isForbiddenFailure(error) || failureStatus(error) === 404;
}

/**
 * `/settings/organization/repository-rules`: the organization's published
 * repository rules baseline, rule by rule, and the history of its revisions.
 * Read only: the server decides who may read (administrators) and what the
 * baseline is; nothing here is policy of the page's own.
 */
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
  // The revision just published, until the banner is dismissed.
  const [published, setPublished] = useState<number | null>(null);
  // After a publish the heading takes focus: it replaces what the person was doing.
  useEffect(() => {
    if (published === null) return;
    const heading = document.querySelector<HTMLElement>(
      '[data-testid="org-repository-rules"] h1',
    );
    heading?.setAttribute("tabindex", "-1");
    heading?.focus();
  }, [published]);
  // A newer revision than the one the draft was made on: move the draft onto it.
  useEffect(() => {
    if (data && drafts.draft && drafts.draft.baseRevision !== data.revision) {
      drafts.rebase(data.revision, data.entries);
    }
  }, [data?.revision, drafts.draft?.baseRevision]);
  // The notice replaces what the person was doing, so it takes focus.
  const staleRevision = drafts.draft?.staleRevision ?? null;
  useEffect(() => {
    if (staleRevision === null) return;
    const notice = document.querySelector<HTMLElement>(
      '[data-testid="org-rules-stale"]',
    );
    notice?.setAttribute("tabindex", "-1");
    notice?.focus();
  }, [staleRevision]);
  // The rules as they would be once the draft is published.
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
  /** What a changed cell used to say, as text, so the change never rests on colour. */
  const was = (row: RuleEntry, read: (entry: RuleEntry) => MessageKey) => {
    const before = publishedBy.get(row.ruleKey);
    if (!before || !changedKeys.has(row.ruleKey)) return null;
    if (read(before) === read(row)) return null;
    return (
      <UI.Text variant="muted">
        {translate("settings.repositoryRules.was", {
          value: translate(read(before)),
        })}
      </UI.Text>
    );
  };
  /** A rule on one line, for comparing two versions of it. */
  const describe = (entry: RuleEntry) =>
    [
      translate(enforcementOf(entry)),
      translate(accessOf(entry)),
      summarize(entry, translate),
    ].join(" · ");
  const editedBadge = (row: RuleEntry) =>
    changedKeys.has(row.ruleKey)
      ? <UI.Badge>{translate("settings.repositoryRules.edited")}</UI.Badge>
      : null;
  const addControl = data && missing.length > 0
    ? (
      <UI.Popover
        label={translate("settings.repositoryRules.add.menu")}
        onOpenChange={setAdding}
        open={adding}
        trigger={translate("settings.repositoryRules.add")}
        triggerAppearance="toolbar"
        variant="interactive"
      >
        <UI.Menu
          aria-label={translate("settings.repositoryRules.add.menu")}
          items={missing.map((key) => ({
            id: key,
            label: translate(RULE_NAME[key]),
          }))}
          onSelect={(key) => {
            setAdding(false);
            openEditor(key);
          }}
        />
      </UI.Popover>
    )
    : null;
  const refusal = waiting && forbidden
    ? translate("settings.repositoryRules.forbidden")
    : null;
  // Rows already loaded stay on screen whatever a later read does.
  const history = versions.data?.pages.flatMap((page) => page.items) ?? [];
  const firstReadFailed = versions.isError && !versions.data;
  const moreFailed = versions.isFetchNextPageError;
  /**
   * Loads the next page of the History. The button that had focus is gone when
   * that was the last page, or becomes a notice when it failed: either way
   * focus goes to what replaced it, never to the page body.
   */
  const loadMoreHistory = async () => {
    const shown = history.length;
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
      // The last page: the first row it added, so a reader goes on from where they were.
      return document.querySelector<HTMLElement>(
        '[data-testid="org-rules-history-rows"]',
      )?.querySelectorAll<HTMLElement>('tbody tr, [role="listitem"]')[shown];
    });
  };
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
      <UI.SettingsContent data-testid="org-repository-rules">
        <UI.Inline variant="between">
          <UI.Stack gap="tight">
            <UI.Heading level="page">
              {translate("settings.repositoryRules.title")}
            </UI.Heading>
            <UI.Text variant="muted">
              {translate("settings.repositoryRules.description")}
            </UI.Text>
            <UI.Text variant="muted">
              {translate("settings.repositoryRules.guide")}
            </UI.Text>
          </UI.Stack>
          {shown.length > 0 ? addControl : null}
        </UI.Inline>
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
        {refusal
          ? <UI.AlertBanner tone="information">{refusal}</UI.AlertBanner>
          : null}
        {waiting && rules.isPending
          ? (
            <LoadingArea page>
              <div
                aria-busy="true"
                aria-label={translate("settings.repositoryRules.loading")}
                data-testid="org-rules-loading"
                role="status"
              >
                <UI.Stack gap="compact">
                  {[0, 1, 2, 3, 4].map((row) => (
                    <UI.Skeleton key={row} shape="row" />
                  ))}
                </UI.Stack>
              </div>
            </LoadingArea>
          )
          : null}
        {waiting && rules.isError && !forbidden
          ? (
            <LoadFailed
              error={rules.error}
              action={
                <UI.Button
                  loading={rules.isFetching}
                  onClick={() => void rules.refetch()}
                  type="button"
                >
                  {translate("core.actions.retry")}
                </UI.Button>
              }
              title={translate("settings.repositoryRules.loadError")}
            />
          )
          : null}
        {data
          ? (
            <>
              {shown.length === 0
                ? (
                  <UI.EmptyState
                    description={translate(
                      "settings.repositoryRules.empty.description",
                    )}
                    title={translate("settings.repositoryRules.empty.title")}
                    action={addControl}
                  />
                )
                : (
                  <>
                    {data.revision > 0
                      ? (
                        <UI.Text
                          variant="muted"
                          data-testid="org-rules-current"
                        >
                          {translate("settings.repositoryRules.current", {
                            revision: data.revision,
                            published: data.createdAt
                              ? when.format(new Date(data.createdAt))
                              : "",
                          })}
                        </UI.Text>
                      )
                      : null}
                    {phone
                      ? (
                        <UI.Disclosure
                          summary={translate(
                            "settings.repositoryRules.help.phoneSummary",
                          )}
                        >
                          <UI.Stack gap="compact">
                            <UI.Text>
                              {translate(
                                "repository.rules.column.enforcement.help",
                              )}
                            </UI.Text>
                            <UI.Text>
                              {translate(
                                "settings.repositoryRules.help.access",
                              )}
                            </UI.Text>
                          </UI.Stack>
                        </UI.Disclosure>
                      )
                      : null}
                    {phone
                      ? (
                        <div
                          role="list"
                          aria-label={translate(
                            "settings.repositoryRules.table.caption",
                          )}
                        >
                          {shown.map((row) => (
                            <div key={row.ruleKey} role="listitem">
                              <UI.ListRow
                                badge={editedBadge(row)}
                                controlLabel={translate(
                                  "settings.repositoryRules.edit.named",
                                  { rule: translate(RULE_NAME[row.ruleKey]) },
                                )}
                                detail={
                                  <UI.Stack gap="tight">
                                    <UI.Text variant="caption">
                                      {translate(
                                        "settings.repositoryRules.enforcementAccess",
                                        {
                                          enforcement: translate(
                                            enforcementOf(row),
                                          ),
                                          access: translate(
                                            row.locked
                                              ? "settings.repositoryRules.access.lockedShort"
                                              : "settings.repositoryRules.access.overrideShort",
                                          ),
                                        },
                                      )}
                                    </UI.Text>
                                    <UI.Text variant="caption">
                                      {summarize(row, translate)}
                                    </UI.Text>
                                  </UI.Stack>
                                }
                                onSelect={() =>
                                  openEditor(row.ruleKey)}
                                title={translate(RULE_NAME[row.ruleKey])}
                                trailing={
                                  <>
                                    {was(row, enforcementOf)}
                                    {was(row, accessOf)}
                                  </>
                                }
                              />
                            </div>
                          ))}
                        </div>
                      )
                      : (
                        <UI.DataTable<RuleEntry>
                          caption={translate(
                            "settings.repositoryRules.table.caption",
                          )}
                          captionHidden
                          columns={[
                            {
                              id: "rule",
                              header: translate(
                                "settings.repositoryRules.column.rule",
                              ),
                              cell: (row) => (
                                <UI.Stack gap="tight">
                                  <UI.Inline>
                                    <UI.Text>
                                      {translate(RULE_NAME[row.ruleKey])}
                                    </UI.Text>
                                    {editedBadge(row)}
                                  </UI.Inline>
                                  <UI.ExpandableText
                                    hideControlLabel={translate(
                                      "repository.rules.summary.hide.named",
                                      {
                                        rule: translate(RULE_NAME[row.ruleKey]),
                                      },
                                    )}
                                    hideLabel={translate(
                                      "core.actions.showLess",
                                    )}
                                    showControlLabel={translate(
                                      "repository.rules.summary.show.named",
                                      {
                                        rule: translate(RULE_NAME[row.ruleKey]),
                                      },
                                    )}
                                    showLabel={translate(
                                      "core.actions.showAll",
                                    )}
                                  >
                                    {summarize(row, translate)}
                                  </UI.ExpandableText>
                                </UI.Stack>
                              ),
                            },
                            {
                              id: "enforcement",
                              header: (
                                <UI.Inline gap="compact">
                                  {translate(
                                    "settings.repositoryRules.column.enforcement",
                                  )}
                                  <UI.HelpTip
                                    closeLabel={translate(
                                      "repository.rules.help.close",
                                    )}
                                    label={translate(
                                      "repository.rules.help.enforcement",
                                    )}
                                  >
                                    {translate(
                                      "repository.rules.column.enforcement.help",
                                    )}
                                  </UI.HelpTip>
                                </UI.Inline>
                              ),
                              cell: (row) => (
                                <UI.Stack gap="tight">
                                  <UI.Text>
                                    {translate(enforcementOf(row))}
                                  </UI.Text>
                                  {was(row, enforcementOf)}
                                </UI.Stack>
                              ),
                            },
                            {
                              id: "access",
                              header: (
                                <UI.Inline gap="compact">
                                  {translate(
                                    "settings.repositoryRules.column.access",
                                  )}
                                  <UI.HelpTip
                                    closeLabel={translate(
                                      "repository.rules.help.close",
                                    )}
                                    label={translate(
                                      "settings.repositoryRules.help.accessLabel",
                                    )}
                                  >
                                    {translate(
                                      "settings.repositoryRules.help.access",
                                    )}
                                  </UI.HelpTip>
                                </UI.Inline>
                              ),
                              cell: (row) => (
                                <UI.Stack gap="tight">
                                  <UI.Text>{translate(accessOf(row))}</UI.Text>
                                  {was(row, accessOf)}
                                </UI.Stack>
                              ),
                            },
                            {
                              id: "actions",
                              header: translate(
                                "settings.repositoryRules.column.actions",
                              ),
                              cell: (row) => (
                                <UI.Button
                                  aria-label={translate(
                                    "settings.repositoryRules.edit.named",
                                    { rule: translate(RULE_NAME[row.ruleKey]) },
                                  )}
                                  onClick={() => openEditor(row.ruleKey)}
                                  type="button"
                                  variant="outline"
                                >
                                  {translate("settings.repositoryRules.edit")}
                                </UI.Button>
                              ),
                            },
                          ]}
                          emptyMessage={translate(
                            "settings.repositoryRules.empty.title",
                          )}
                          error={translate(
                            "settings.repositoryRules.loadError",
                          )}
                          getRowKey={(row) => row.ruleKey}
                          rows={shown}
                          state="ready"
                          variant="table"
                        />
                      )}
                    {data.revision > 0
                      ? (
                        <>
                          <UI.Heading
                            data-testid="org-rules-history-title"
                            level="section"
                          >
                            {translate(
                              "settings.repositoryRules.history.title",
                            )}
                          </UI.Heading>
                          {offline && versions.isPending
                            ? <OfflineRead />
                            : phone && versions.isPending
                            ? (
                              <div
                                aria-busy="true"
                                aria-label={translate(
                                  "settings.repositoryRules.history.loading",
                                )}
                                data-testid="org-rules-history-loading"
                                role="status"
                              >
                                <UI.Stack gap="compact">
                                  {[0, 1, 2].map((row) => (
                                    <UI.Skeleton key={row} shape="row" />
                                  ))}
                                </UI.Stack>
                              </div>
                            )
                            : firstReadFailed
                            ? (
                              <UI.ErrorState
                                action={
                                  <UI.Button
                                    loading={versions.isFetching}
                                    onClick={() => void versions.refetch()}
                                    type="button"
                                  >
                                    {translate("core.actions.retry")}
                                  </UI.Button>
                                }
                                title={translate(
                                  "settings.repositoryRules.history.loadError",
                                )}
                              />
                            )
                            : phone && history.length > 0
                            ? (
                              <div
                                aria-label={translate(
                                  "settings.repositoryRules.history.caption",
                                )}
                                data-testid="org-rules-history-rows"
                                role="list"
                              >
                                {history.map((row) => (
                                  <div key={row.id} role="listitem">
                                    <UI.ListRow
                                      detail={translate(
                                        "settings.repositoryRules.history.detail",
                                        {
                                          published: when.format(
                                            new Date(row.createdAt),
                                          ),
                                          count: row.entries.length,
                                        },
                                      )}
                                      title={translate(
                                        "settings.repositoryRules.history.revision",
                                        { revision: row.revision },
                                      )}
                                    />
                                  </div>
                                ))}
                              </div>
                            )
                            : (
                              <div data-testid="org-rules-history-rows">
                                <UI.DataTable<
                                  NonNullable<typeof history>[number]
                                >
                                  caption={translate(
                                    "settings.repositoryRules.history.caption",
                                  )}
                                  captionHidden
                                  columns={[
                                    {
                                      id: "revision",
                                      header: translate(
                                        "settings.repositoryRules.history.column.revision",
                                      ),
                                      cell: (row) => String(row.revision),
                                    },
                                    {
                                      id: "published",
                                      header: translate(
                                        "settings.repositoryRules.history.column.published",
                                      ),
                                      cell: (row) =>
                                        when.format(new Date(row.createdAt)),
                                    },
                                    {
                                      id: "rules",
                                      header: translate(
                                        "settings.repositoryRules.history.column.rules",
                                      ),
                                      cell: (row) => String(row.entries.length),
                                    },
                                  ]}
                                  emptyMessage={translate(
                                    "settings.repositoryRules.history.empty",
                                  )}
                                  error={translate(
                                    "settings.repositoryRules.history.loadError",
                                  )}
                                  getRowKey={(row) => row.id}
                                  rows={history}
                                  state={versions.isPending
                                    ? "loading"
                                    : history.length === 0
                                    ? "empty"
                                    : "ready"}
                                  variant="table"
                                />
                              </div>
                            )}
                          {moreFailed
                            ? (
                              <UI.InlineNotice
                                action={
                                  <UI.Button
                                    data-testid="org-rules-history-retry"
                                    loading={versions.isFetchingNextPage}
                                    onClick={() => void loadMoreHistory()}
                                    type="button"
                                    variant="secondary"
                                  >
                                    {translate("core.actions.retry")}
                                  </UI.Button>
                                }
                                tone="error"
                              >
                                {translate(
                                  "settings.repositoryRules.history.loadMoreError",
                                )}
                              </UI.InlineNotice>
                            )
                            : versions.hasNextPage
                            ? (
                              <UI.Inline>
                                <UI.Button
                                  data-testid="org-rules-history-more"
                                  loading={versions.isFetchingNextPage}
                                  onClick={() => void loadMoreHistory()}
                                  type="button"
                                  variant="outline"
                                >
                                  {translate(
                                    "settings.repositoryRules.history.loadMore",
                                  )}
                                </UI.Button>
                              </UI.Inline>
                            )
                            : null}
                        </>
                      )
                      : null}
                  </>
                )}
            </>
          )
          : null}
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
                  variant="outline"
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
                // The draft bar that held Discard is gone: start from the top of the page.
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
