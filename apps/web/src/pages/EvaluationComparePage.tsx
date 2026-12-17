import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import { LoadFailedAction } from "@/components/load-failed";
import { Notice, Panel } from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type DataTableColumn,
  StackedRow,
} from "@/components/ui/data-table";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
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
import { ShellSlot } from "../shell/shell-slots.tsx";
import { useBuiltInNames } from "./library/built-in-names.ts";
import {
  COMPARE_OPENER,
  EvaluationComparePicker,
} from "./EvaluationComparePicker.tsx";
import {
  caseNames,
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
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const SHORT_ID_LENGTH = 8;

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
  return caseNames((results.data?.pages ?? []).flatMap((page) => page.items));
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
    <div className="flex flex-col gap-3">
      {phone
        ? (
          <div
            aria-label={translate("library.compare.group.listLabel", { name })}
            className="flex flex-col"
            role="list"
          >
            {visible.map((row) => (
              <div data-case={row.caseId} key={key(row)} role="listitem">
                <StackedRow title={labels.caseName(row.caseId)}>
                  <p className="text-xs text-muted-foreground">{what(row)}</p>
                </StackedRow>
              </div>
            ))}
          </div>
        )
        : (
          <DataTable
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
          <Button
            className="self-start"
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
            variant="outline"
          >
            {translate("library.compare.group.showMore", { count: hidden })}
          </Button>
        )
        : null}
    </div>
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
      <div aria-label={name} className="flex flex-col" role="list">
        {rows.map((row) => (
          <div data-case={row.caseId} key={key(row)} role="listitem">
            <StackedRow title={labels.caseName(row.caseId)}>
              <p className="text-xs text-muted-foreground">{line(row)}</p>
            </StackedRow>
          </div>
        ))}
      </div>
    )
    : (
      <DataTable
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

function ChangeBadge({ change }: { readonly change: CompareChange }) {
  const { translate } = useI18n();
  switch (change.kind) {
    case "up":
      return (
        <ToneBadge tone="success">
          {translate("library.compare.change.up", { points: change.points })}
        </ToneBadge>
      );
    case "down":
      return (
        <ToneBadge tone="danger">
          {translate("library.compare.change.down", { points: change.points })}
        </ToneBadge>
      );
    case "same":
      return (
        <ToneBadge tone="neutral">
          {translate("library.compare.change.same")}
        </ToneBadge>
      );
    case "unavailable":
      return (
        <ToneBadge tone="neutral">
          {translate("library.compare.change.unavailable")}
        </ToneBadge>
      );
  }
}

function SideCell({ side }: { readonly side: CompareSide }) {
  const { translate, locale } = useI18n();
  if (side.rate === null) {
    return (
      <p className="text-sm text-muted-foreground">
        {translate("library.compare.side.none")}
      </p>
    );
  }
  return (
    <div className="flex flex-col">
      <p className="text-sm">
        {translate("library.compare.side.rate", {
          rate: percentOf(side.rate).toLocaleString(locale),
        })}
      </p>
      <p className="text-xs text-muted-foreground">
        {translate("library.compare.side.measured", {
          measured: side.measured,
          total: side.total,
        })}
      </p>
    </div>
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
  const named = useBuiltInNames();
  const leftNames = useCaseNames(batchId);
  const rightNames = useCaseNames(other);
  const text = (words: Words) => translate(words.key, words.values);
  const back = () =>
    void navigate({ to: "/library", search: { tab: "evaluations" } });

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
        items={[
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
    <PageHeader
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
        <SettingsContent data-testid="evaluation-compare" variant="wide">
          {heading}
          {missing
            ? (
              <NothingHereState
                title={translate("library.evaluation.notFound.title")}
                description={translate(
                  "library.evaluation.notFound.description",
                )}
                action={{
                  label: translate("library.evaluation.back"),
                  onClick: back,
                }}
              />
            )
            : (
              <LoadFailed
                error={failed.error}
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
                  <LoadFailedAction
                    onClick={() => {
                      void left.refetch();
                      void right.refetch();
                      void comparison.refetch();
                    }}
                  >
                    {translate("library.evaluation.error.retry")}
                  </LoadFailedAction>
                }
              />
            )}
        </SettingsContent>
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
        <SettingsContent data-testid="evaluation-compare" variant="wide">
          {heading}
          <LoadingArea page>
            <div className="flex flex-col gap-3" aria-busy="true">
              <p className="text-sm text-muted-foreground" role="status">
                {translate("library.loading")}
              </p>
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          </LoadingArea>
        </SettingsContent>
      </>
    );
  }

  const first = left.data && named(left.data);
  const second = right.data && named(right.data);
  const result = comparison.data;
  const refusal = compareRefusal(result);
  const names = scorerNames(first, second);
  const caseLabel = (id: string) =>
    leftNames.get(id) ?? rightNames.get(id) ?? id.slice(0, SHORT_ID_LENGTH);
  const labels: Labels = {
    text,
    caseName: caseLabel,
    scorerName: (id) => names.get(id) ?? id.slice(0, SHORT_ID_LENGTH),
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
        <SettingsContent data-testid="evaluation-compare" variant="wide">
          <PageHeader variant="list" flush title={heading2} />
          <EvaluationComparePicker
            current={first}
            onOpenChange={setPicking}
            open={picking}
          />
          <Empty
            data-state="empty"
            data-testid="evaluation-compare-refused"
            className="gap-4 p-8 font-sans text-foreground"
          >
            <EmptyHeader>
              <h2 className="text-lg font-medium tracking-tight text-foreground">
                {translate("library.compare.refused.title")}
              </h2>
              <EmptyDescription>
                {refusal === "different_dataset"
                  ? translate("library.compare.refused.different_dataset", {
                    left: first.datasetName,
                    right: second.datasetName,
                  })
                  : translate(`library.compare.refused.${refusal}`)}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                data-testid={COMPARE_OPENER}
                variant="outline"
                onClick={() => setPicking(true)}
              >
                {translate("library.compare.refused.action")}
              </Button>
            </EmptyContent>
          </Empty>
        </SettingsContent>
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
  const columnsOf = (): DataTableColumn<CompareMeasure>[] => [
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
      cell: (measure) => <ChangeBadge change={measure.change} />,
    },
  ];
  const liveNotices = liveSides(first, second).map((side) => {
    const version = compareSideVersion(first, second, side);
    return (
      <Notice key={side} tone="information" role="status">
        {version === null
          ? translate("library.compare.live.named", {
            title: titleOf(side === "left" ? first : second),
          })
          : translate("library.compare.live.version", { version })}
      </Notice>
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
      <SettingsContent data-testid="evaluation-compare" variant="wide">
        <PageHeader
          variant="list"
          flush
          title={heading2}
          subtitle={translate("library.compare.subtitle", {
            set: first.datasetName,
            cases: sharedCaseCount(result),
            scorers: measures.length,
          })}
        />
        {liveNotices}
        <div className="flex flex-col gap-6">
          <Panel
            data-testid="evaluation-compare-measures"
            title={translate("library.compare.measures.title")}
          >
            {phone
              ? (
                <div
                  aria-label={translate("library.compare.measures.label")}
                  className="flex flex-col"
                  role="list"
                >
                  {measures.map((measure) => (
                    <div
                      data-scorer={measure.scorerId}
                      key={measure.scorerId}
                      role="listitem"
                    >
                      <StackedRow
                        title={labels.scorerName(measure.scorerId)}
                      >
                        <div className="flex flex-col gap-2">
                          <div className="flex flex-col">
                            <p className="text-xs text-muted-foreground">
                              {sideName("left")}
                            </p>
                            <SideCell side={measure.left} />
                          </div>
                          <div className="flex flex-col">
                            <p className="text-xs text-muted-foreground">
                              {sideName("right")}
                            </p>
                            <SideCell side={measure.right} />
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <ChangeBadge change={measure.change} />
                          </div>
                        </div>
                      </StackedRow>
                    </div>
                  ))}
                </div>
              )
              : (
                <DataTable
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
            <p className="text-xs text-muted-foreground">
              {translate("library.compare.caption")}
            </p>
          </Panel>

          <Panel
            data-testid="evaluation-compare-changes"
            title={translate("library.compare.changes.title")}
          >
            {populated.length === 0 && onlyGroups.length === 0
              ? (
                <p className="text-sm text-muted-foreground">
                  {translate("library.compare.changes.none")}
                </p>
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
                    ? (
                      <details className="group flex flex-col">
                        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
                          <span>{heading3}</span>
                          <ChevronDownIcon
                            aria-hidden="true"
                            className="size-4 text-muted-foreground transition-transform group-open:rotate-180"
                          />
                        </summary>
                        <div className="pt-3">{rows}</div>
                      </details>
                    )
                    : (
                      <div className="flex flex-col gap-3">
                        <h3 className="m-0 text-sm font-medium">{heading3}</h3>
                        {rows}
                      </div>
                    )}
                </div>
              );
            })}
            {onlyGroups.map((entry) => (
              <div data-group={`only-${entry.side}`} key={entry.side}>
                <div className="flex flex-col gap-3">
                  <h3 className="m-0 text-sm font-medium">
                    {translate("library.compare.group.heading", {
                      name: entry.name,
                      count: entry.rows.length,
                    })}
                  </h3>
                  <OnlyRows
                    labels={labels}
                    name={entry.name}
                    phone={phone}
                    rows={entry.rows}
                  />
                </div>
              </div>
            ))}
          </Panel>
        </div>
      </SettingsContent>
    </>
  );
}
