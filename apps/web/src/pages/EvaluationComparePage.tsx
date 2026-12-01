import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { EvaluationBatch } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  evaluationBatchQueryOptions,
  evaluationComparisonQueryOptions,
  evaluationResultsQueryOptions,
} from "../api/query.ts";
import {
  asyncKindForError,
  failureStatus,
  isForbiddenFailure,
} from "../app/async-state.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { WORK_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellSlot } from "../shell/shell-slots.tsx";
import {
  COMPARE_OPENER,
  EvaluationComparePicker,
} from "./EvaluationComparePicker.tsx";
import {
  CLOSED_COMPARE_GROUPS,
  COMPARE_GROUPS,
  COMPARE_PAGE_SIZE,
  type CompareChange,
  type CompareGroupId,
  type CompareMeasure,
  compareMeasures,
  compareRefusal,
  type CompareRow,
  type CompareSide,
  compareSideVersion,
  compareTitle,
  groupCompareRows,
  liveSides,
  percentOf,
  sharedCaseCount,
} from "./library/evaluations-compare.ts";
import {
  pinTitle,
  resultWords,
  type Words,
} from "./library/evaluations-state.ts";

const SCORER_LABEL_LENGTH = 8;

function useCaseNames(batchId: string): ReadonlyMap<string, string> {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const results = useInfiniteQuery(
    evaluationResultsQueryOptions(api, scope, batchId, undefined, false, 100),
  );
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = results;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  return new Map(
    (results.data?.pages ?? []).flatMap((page) =>
      page.items.map((item) => [item.caseId, item.caseName] as const)
    ),
  );
}

function scorerNames(
  ...batches: readonly EvaluationBatch[]
): ReadonlyMap<string, string> {
  return new Map(
    batches.flatMap((batch) =>
      batch.scorers.map((scorer) => [scorer.scorerId, scorer.slug] as const)
    ),
  );
}

type Labels = {
  readonly text: (words: Words) => string;
  readonly caseName: (id: string) => string;
  readonly scorerName: (id: string) => string;
};

function GroupRows(
  { group, rows, labels, phone }: {
    readonly group: CompareGroupId;
    readonly rows: readonly CompareRow[];
    readonly labels: Labels;
    readonly phone: boolean;
  },
) {
  const { translate } = useI18n();
  const [shown, setShown] = useState(COMPARE_PAGE_SIZE);
  const visible = rows.slice(0, shown);
  const hidden = rows.length - visible.length;
  const what = (row: CompareRow) =>
    translate("library.compare.row.line", {
      scorer: labels.scorerName(row.scorerId),
      left: labels.text(resultWords({ state: row.left, reason: null }, false)),
      right: labels.text(
        resultWords({ state: row.right, reason: null }, false),
      ),
    });
  const name = translate(`library.compare.group.${group}`);
  const key = (row: CompareRow) => `${row.caseId}:${row.scorerId}`;
  return (
    <UI.Stack gap="standard">
      {phone
        ? (
          <UI.Stack
            aria-label={translate("library.compare.group.listLabel", { name })}
            gap="none"
            role="list"
          >
            {visible.map((row) => (
              <div data-case={row.caseId} key={key(row)} role="listitem">
                <UI.StackedRow title={labels.caseName(row.caseId)}>
                  <UI.Text variant="caption">{what(row)}</UI.Text>
                </UI.StackedRow>
              </div>
            ))}
          </UI.Stack>
        )
        : (
          <UI.DataTable
            caption={translate("library.compare.group.listLabel", { name })}
            captionHidden
            columns={[
              {
                id: "case",
                header: translate("library.compare.column.case"),
                cell: (row: CompareRow) => labels.caseName(row.caseId),
              },
              {
                id: "what",
                header: translate("library.compare.column.what"),
                cell: what,
              },
            ]}
            getRowAttributes={(row: CompareRow) => ({
              "data-case": row.caseId,
            })}
            getRowKey={key}
            rows={visible}
            variant="ruled"
          />
        )}
      {hidden > 0
        ? (
          <UI.Button
            onClick={() => {
              const firstNew = visible.length;
              setShown(rows.length);
              focusAfterPaint(() =>
                document
                  .querySelector(`[data-group="${group}"]`)
                  ?.querySelectorAll<HTMLElement>(
                    phone ? '[role="listitem"]' : "tbody tr",
                  )[firstNew]
              );
            }}
            type="button"
            variant="secondary"
          >
            {translate("library.compare.group.showMore", { count: hidden })}
          </UI.Button>
        )
        : null}
    </UI.Stack>
  );
}

function OnlyRows(
  { rows, labels, phone, name }: {
    readonly rows: readonly {
      readonly caseId: string;
      readonly scorerId: string;
    }[];
    readonly labels: Labels;
    readonly phone: boolean;
    readonly name: string;
  },
) {
  const { translate } = useI18n();
  const line = (row: { readonly scorerId: string }) =>
    translate("library.compare.only.row", {
      scorer: labels.scorerName(row.scorerId),
    });
  const key = (row: { readonly caseId: string; readonly scorerId: string }) =>
    `${row.caseId}:${row.scorerId}`;
  return phone
    ? (
      <UI.Stack aria-label={name} gap="none" role="list">
        {rows.map((row) => (
          <div data-case={row.caseId} key={key(row)} role="listitem">
            <UI.StackedRow title={labels.caseName(row.caseId)}>
              <UI.Text variant="caption">{line(row)}</UI.Text>
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    )
    : (
      <UI.DataTable
        caption={name}
        captionHidden
        columns={[
          {
            id: "case",
            header: translate("library.compare.column.case"),
            cell: (row: { readonly caseId: string }) =>
              labels.caseName(row.caseId),
          },
          {
            id: "what",
            header: translate("library.compare.column.what"),
            cell: line,
          },
        ]}
        getRowAttributes={(
          row: { readonly caseId: string },
        ) => ({ "data-case": row.caseId })}
        getRowKey={key}
        rows={[...rows]}
        variant="ruled"
      />
    );
}

function changeBadge(
  change: CompareChange,
  translate: (key: never, values?: Record<string, string | number>) => string,
) {
  const say = translate as (
    key: string,
    values?: Record<string, string | number>,
  ) => string;
  switch (change.kind) {
    case "up":
      return (
        <UI.Badge tone="success">
          {say("library.compare.change.up", { points: change.points })}
        </UI.Badge>
      );
    case "down":
      return (
        <UI.Badge tone="danger">
          {say("library.compare.change.down", { points: change.points })}
        </UI.Badge>
      );
    case "same":
      return <UI.Badge>{say("library.compare.change.same")}</UI.Badge>;
    case "unavailable":
      return <UI.Badge>{say("library.compare.change.unavailable")}</UI.Badge>;
  }
}

function SideCell({ side }: { readonly side: CompareSide }) {
  const { translate, locale } = useI18n();
  if (side.rate === null) {
    return (
      <UI.Text variant="muted">
        {translate("library.compare.side.none")}
      </UI.Text>
    );
  }
  return (
    <UI.Stack gap="none">
      <UI.Text>
        {translate("library.compare.side.rate", {
          rate: percentOf(side.rate).toLocaleString(locale),
        })}
      </UI.Text>
      <UI.Text variant="caption">
        {translate("library.compare.side.measured", {
          measured: side.measured,
          total: side.total,
        })}
      </UI.Text>
    </UI.Stack>
  );
}

export function EvaluationComparePage(
  { batchId, other }: { readonly batchId: string; readonly other: string },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const [picking, setPicking] = useState(false);
  useRestoreOrganizationScope();
  const left = useQuery(evaluationBatchQueryOptions(api, scope, batchId));
  const right = useQuery(evaluationBatchQueryOptions(api, scope, other));
  const live = liveSides(left.data, right.data).length > 0;
  const comparison = useQuery(
    evaluationComparisonQueryOptions(api, scope, batchId, other, live),
  );
  const leftNames = useCaseNames(batchId);
  const rightNames = useCaseNames(other);
  const text = (words: Words) => translate(words.key, words.values);
  const back = () =>
    void navigate({ to: "/library", search: { tab: "evaluations" } });

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <UI.Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
        items={[
          { href: WORK_HOME, label: translate("shell.navigation.workspace") },
          {
            href: "/library?tab=evaluations",
            label: translate("library.title"),
          },
          { label: translate("library.compare.crumb") },
        ]}
      />
    </ShellSlot>
  );
  const heading = (
    <UI.PageHeader
      variant="list"
      flush
      title={translate("library.compare.crumb")}
    />
  );

  const failed = [left, right, comparison].find((query) => query.isError);
  if (failed !== undefined || other === "") {
    const status = failed === undefined ? 404 : failureStatus(failed.error);
    const missing = failed === undefined || status === 404 ||
      isForbiddenFailure(failed.error);
    const offline = failed !== undefined && !missing &&
      asyncKindForError(failed.error) === "offline";
    return (
      <>
        {breadcrumbs}
        <UI.SettingsContent data-testid="evaluation-compare" variant="wide">
          {heading}
          {missing
            ? (
              <UI.EmptyState
                title={translate("library.evaluation.notFound.title")}
                description={translate(
                  "library.evaluation.notFound.description",
                )}
                action={
                  <UI.Button variant="secondary" onClick={back}>
                    {translate("library.evaluation.back")}
                  </UI.Button>
                }
                variant="filtered"
              />
            )
            : (
              <UI.ErrorState
                title={translate(
                  offline
                    ? "library.offlineTitle"
                    : "library.compare.error.title",
                )}
                description={translate(
                  offline
                    ? "library.offlineDescription"
                    : "library.error.description",
                )}
                action={
                  <UI.Button
                    variant="secondary"
                    onClick={() => {
                      void left.refetch();
                      void right.refetch();
                      void comparison.refetch();
                    }}
                  >
                    {translate("library.evaluation.error.retry")}
                  </UI.Button>
                }
              />
            )}
        </UI.SettingsContent>
      </>
    );
  }

  if (
    left.data === undefined || right.data === undefined ||
    comparison.data === undefined
  ) {
    return (
      <>
        {breadcrumbs}
        <UI.SettingsContent data-testid="evaluation-compare" variant="wide">
          {heading}
          <UI.Stack gap="standard" aria-busy="true">
            <UI.Text variant="muted" role="status">
              {translate("library.loading")}
            </UI.Text>
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
          </UI.Stack>
        </UI.SettingsContent>
      </>
    );
  }

  const first = left.data;
  const second = right.data;
  const result = comparison.data;
  const refusal = compareRefusal(result);
  const names = scorerNames(first, second);
  const caseLabel = (id: string) =>
    leftNames.get(id) ?? rightNames.get(id) ?? id.slice(0, SCORER_LABEL_LENGTH);
  const labels: Labels = {
    text,
    caseName: caseLabel,
    scorerName: (id) => names.get(id) ?? id.slice(0, SCORER_LABEL_LENGTH),
  };
  const titleOf = (run: EvaluationBatch) =>
    text(pinTitle(run.candidate, run.candidateDefinition));
  const title = compareTitle(
    first,
    second,
    (run) => pinTitle(run.candidate, run.candidateDefinition),
  );
  const heading2 = title.kind === "same"
    ? translate("library.compare.title.same", {
      name: title.name,
      left: title.left,
      right: title.right,
    })
    : translate("library.compare.title.two", {
      left: text(title.left),
      right: text(title.right),
    });

  if (refusal !== null) {
    return (
      <>
        {breadcrumbs}
        <UI.SettingsContent data-testid="evaluation-compare" variant="wide">
          <UI.PageHeader variant="list" flush title={heading2} />
          <EvaluationComparePicker
            current={first}
            onOpenChange={setPicking}
            open={picking}
          />
          <UI.EmptyState
            data-testid="evaluation-compare-refused"
            title={translate("library.compare.refused.title")}
            description={refusal === "different_dataset"
              ? translate("library.compare.refused.different_dataset", {
                left: first.datasetName,
                right: second.datasetName,
              })
              : translate(`library.compare.refused.${refusal}`)}
            action={
              <UI.Button
                data-testid={COMPARE_OPENER}
                variant="secondary"
                onClick={() => setPicking(true)}
              >
                {translate("library.compare.refused.action")}
              </UI.Button>
            }
            variant="filtered"
          />
        </UI.SettingsContent>
      </>
    );
  }

  const measures = compareMeasures(result);
  const groups = groupCompareRows(result.cases);
  const sideName = (side: "left" | "right") => {
    const version = compareSideVersion(first, second, side);
    return version === null
      ? titleOf(side === "left" ? first : second)
      : translate("library.compare.side.version", { version });
  };
  const columnsOf = (): UI.DataTableColumn<CompareMeasure>[] => [
    {
      id: "scorer",
      header: translate("library.compare.column.scorer"),
      cell: (measure) => labels.scorerName(measure.scorerId),
    },
    {
      id: "left",
      header: sideName("left"),
      cell: (measure) => <SideCell side={measure.left} />,
    },
    {
      id: "right",
      header: sideName("right"),
      cell: (measure) => <SideCell side={measure.right} />,
    },
    {
      id: "change",
      header: translate("library.compare.column.change"),
      cell: (measure) =>
        changeBadge(
          measure.change,
          translate as Parameters<typeof changeBadge>[1],
        ),
    },
  ];
  const liveNotices = liveSides(first, second).map((side) => {
    const version = compareSideVersion(first, second, side);
    return (
      <UI.InlineNotice key={side} tone="information" role="status">
        {version === null
          ? translate("library.compare.live.named", {
            title: titleOf(side === "left" ? first : second),
          })
          : translate("library.compare.live.version", { version })}
      </UI.InlineNotice>
    );
  });
  const onlyGroups = [
    { side: "left" as const, rows: result.onlyLeft },
    { side: "right" as const, rows: result.onlyRight },
  ].filter((entry) => entry.rows.length > 0).map((entry) => {
    const version = compareSideVersion(first, second, entry.side);
    const name = version === null
      ? translate("library.compare.only.named", {
        title: titleOf(entry.side === "left" ? first : second),
      })
      : translate("library.compare.only.version", { version });
    return { ...entry, name };
  });
  const populated = COMPARE_GROUPS.filter((group) => groups[group].length > 0);

  return (
    <>
      {breadcrumbs}
      <UI.SettingsContent data-testid="evaluation-compare" variant="wide">
        <UI.PageHeader
          variant="list"
          flush
          title={heading2}
          subtitle={
            <UI.Text variant="muted">
              {translate("library.compare.subtitle", {
                set: first.datasetName,
                cases: sharedCaseCount(result),
                scorers: measures.length,
              })}
            </UI.Text>
          }
        />
        {liveNotices}
        <UI.Stack gap="spacious">
          <UI.SettingsSection
            data-testid="evaluation-compare-measures"
            title={translate("library.compare.measures.title")}
            variant="stack"
          >
            {phone
              ? (
                <UI.Stack
                  aria-label={translate("library.compare.measures.label")}
                  gap="none"
                  role="list"
                >
                  {measures.map((measure) => (
                    <div
                      data-scorer={measure.scorerId}
                      key={measure.scorerId}
                      role="listitem"
                    >
                      <UI.StackedRow
                        title={labels.scorerName(measure.scorerId)}
                      >
                        <UI.Stack gap="compact">
                          <UI.Stack gap="none">
                            <UI.Text variant="caption">
                              {sideName("left")}
                            </UI.Text>
                            <SideCell side={measure.left} />
                          </UI.Stack>
                          <UI.Stack gap="none">
                            <UI.Text variant="caption">
                              {sideName("right")}
                            </UI.Text>
                            <SideCell side={measure.right} />
                          </UI.Stack>
                          <UI.Inline gap="compact">
                            {changeBadge(
                              measure.change,
                              translate as Parameters<typeof changeBadge>[1],
                            )}
                          </UI.Inline>
                        </UI.Stack>
                      </UI.StackedRow>
                    </div>
                  ))}
                </UI.Stack>
              )
              : (
                <UI.DataTable
                  caption={translate("library.compare.measures.label")}
                  captionHidden
                  columns={columnsOf()}
                  getRowAttributes={(measure: CompareMeasure) => ({
                    "data-scorer": measure.scorerId,
                  })}
                  getRowKey={(measure: CompareMeasure) => measure.scorerId}
                  rows={measures}
                  variant="ruled"
                />
              )}
            <UI.Text variant="caption">
              {translate("library.compare.caption")}
            </UI.Text>
          </UI.SettingsSection>

          <UI.SettingsSection
            data-testid="evaluation-compare-changes"
            title={translate("library.compare.changes.title")}
            variant="stack"
          >
            {populated.length === 0 && onlyGroups.length === 0
              ? (
                <UI.Text variant="muted">
                  {translate("library.compare.changes.none")}
                </UI.Text>
              )
              : null}
            {populated.map((group) => {
              const name = translate(`library.compare.group.${group}`);
              const heading3 = translate("library.compare.group.heading", {
                name,
                count: groups[group].length,
              });
              const rows = (
                <GroupRows
                  group={group}
                  labels={labels}
                  phone={phone}
                  rows={groups[group]}
                />
              );
              return (
                <div data-group={group} key={group}>
                  {CLOSED_COMPARE_GROUPS.has(group)
                    ? <UI.Disclosure summary={heading3}>{rows}</UI.Disclosure>
                    : (
                      <UI.Stack gap="standard">
                        <UI.Heading level="subsection-compact">
                          {heading3}
                        </UI.Heading>
                        {rows}
                      </UI.Stack>
                    )}
                </div>
              );
            })}
            {onlyGroups.map((entry) => (
              <div data-group={`only-${entry.side}`} key={entry.side}>
                <UI.Stack gap="standard">
                  <UI.Heading level="subsection-compact">
                    {translate("library.compare.group.heading", {
                      name: entry.name,
                      count: entry.rows.length,
                    })}
                  </UI.Heading>
                  <OnlyRows
                    labels={labels}
                    name={entry.name}
                    phone={phone}
                    rows={entry.rows}
                  />
                </UI.Stack>
              </div>
            ))}
          </UI.SettingsSection>
        </UI.Stack>
      </UI.SettingsContent>
    </>
  );
}
