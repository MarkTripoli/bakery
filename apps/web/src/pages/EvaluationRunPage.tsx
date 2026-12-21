import { Input } from "@/components/ui/input";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { Notice, type NoticeTone } from "@/components/page-layout";
import { Combobox } from "@/components/ui/combobox";
import { StackedRow } from "@/components/ui/data-table";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { Breadcrumbs, SettingsContent } from "@/components/ui/page-header";
import { LibraryHero } from "@/components/skills/library-hero";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InlineLink } from "@/components/ui/inline-link";
import { HelpTip } from "@/components/help-tip";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";
import { ListNoAccess, useAccessRefusal } from "../app/no-access.tsx";
import type { EvaluationBatch, EvaluationBatchResult } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  COMPARE_OPENER,
  EvaluationComparePicker,
} from "./EvaluationComparePicker.tsx";
import {
  effectiveAccessQueryOptions,
  evaluationAttemptsQueryOptions,
  evaluationBatchIsLive,
  evaluationBatchQueryOptions,
  evaluationResultsQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import { useBuiltInNames } from "./library/built-in-names.ts";
import { EvaluationStartDialog } from "./library/EvaluationStartDialog.tsx";
import { subtractDecimalStrings, usd } from "../screens/usage/usage-money.ts";
import {
  attemptCostKind,
  candidateLink,
  costDetail,
  countLines,
  gateCard,
  groupByCase,
  hasModelScorer,
  pinTitle,
  repeatSummaries,
  type EvaluationTone,
  type ResultFilter,
  resultWords,
  runBadge,
  sampledScorers,
  stateChips,
  statesOfFilter,
  type Words,
} from "./library/evaluations-state.ts";
import {
  nextBatchSize,
  pendingMeasurements,
} from "./library/evaluations-start.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import {
  EmptyState,
  FailedState,
  LoadingRows,
} from "@/components/ui/list-state";
import { UsageMeter } from "./batches/batch-parts.tsx";

const BADGE_VARIANT = {
  neutral: "secondary",
  information: "outline",
  success: "default",
  warning: "outline",
  danger: "destructive",
} as const satisfies Record<
  EvaluationTone,
  "default" | "secondary" | "outline" | "destructive"
>;

/** Money in the page's words: an amount under a cent reads "Less than $0.01", never "$0.00". */

const NOTICE_TONE: Readonly<Record<EvaluationTone, NoticeTone>> = {
  neutral: "information",
  information: "information",
  success: "success",
  warning: "warning",
  danger: "error",
};

function StatTile(
  { label, value, detail }: Readonly<{
    label: string;
    value: ReactNode;
    detail?: ReactNode;
  }>,
) {
  return (
    <section className="flex min-w-0 flex-col gap-1 rounded-lg border p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tracking-tight break-words">
        {value}
      </p>
      {detail
        ? <p className="text-xs text-muted-foreground">{detail}</p>
        : null}
    </section>
  );
}

type FilterOption = Readonly<{ label: string; value: string }>;

function FilterChoices(
  { label, name, onChange, options, value }: Readonly<{
    label: string;
    name: string;
    onChange: (value: string) => void;
    options: readonly FilterOption[];
    value: string;
  }>,
) {
  return (
    <fieldset
      aria-label={label}
      className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0"
    >
      {options.map((option) => (
        <label
          className="relative inline-flex cursor-pointer items-center rounded-md border px-2.5 py-1 text-xs font-medium text-muted-foreground has-checked:border-primary has-checked:bg-muted has-checked:text-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          key={option.value}
        >
          <Input
            checked={option.value === value}
            className="absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-md border-0 p-0 opacity-0 shadow-none"
            name={name}
            onChange={(event) => onChange(event.target.value)}
            type="radio"
            value={option.value}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

function useMoney(): (amount: string) => string {
  const { translate } = useI18n();
  return (amount) =>
    usd(
      amount,
      (smallest) =>
        translate("library.evaluation.cost.lessThanCent", { amount: smallest }),
    );
}

/** The attempts behind one result, read only once the person opens them. */
function Attempts(
  { resultId, scorer }: { readonly resultId: string; readonly scorer: string },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const money = useMoney();
  const attempts = useQuery(
    evaluationAttemptsQueryOptions(api, scope, resultId),
  );
  if (attempts.isError) {
    return (
      <p className="text-xs text-foreground/70">
        {translate("library.evaluation.attempts.error")}
      </p>
    );
  }
  if (attempts.isPending) {
    return (
      <LoadingArea>
        <p
          className="text-xs text-foreground/70"
          aria-busy="true"
          role="status"
        >
          {translate("library.evaluation.attempts.loading")}
        </p>
      </LoadingArea>
    );
  }
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(iso));
  // Newest first, as the design asks.
  const rows = [...attempts.data].sort((a, b) => b.attemptNo - a.attemptNo);
  return (
    <div
      className="flex flex-col gap-1 pl-4"
      aria-label={translate("library.evaluation.attempts.label", { scorer })}
      role="list"
    >
      {rows.map((attempt) => {
        const words = resultWords(attempt, false);
        const reason = attempt.reason?.trim() ?? "";
        // An attempt cut short says so in its own words; the rest read as a result does.
        const state = attempt.state === "interrupted"
          ? reason === ""
            ? translate("library.evaluation.attempts.interruptedBare")
            : translate("library.evaluation.attempts.interrupted", { reason })
          : translate(words.key, words.values);
        const kind = attemptCostKind(attempt.usage);
        const when = time(attempt.startedAt ?? attempt.createdAt);
        return (
          <div key={attempt.id} role="listitem">
            <p className="text-xs text-foreground/70">
              {kind === null
                ? translate("library.evaluation.attempts.line", {
                  number: attempt.attemptNo,
                  time: when,
                  state,
                })
                : translate("library.evaluation.attempts.lineCost", {
                  number: attempt.attemptNo,
                  time: when,
                  state,
                  cost: kind === "unknown" || attempt.usage?.costUsd == null
                    ? translate("library.evaluation.attempts.cost.unknown")
                    : translate(
                      `library.evaluation.attempts.cost.${kind}` as const,
                      { amount: money(attempt.usage.costUsd) },
                    ),
                })}
            </p>
          </div>
        );
      })}
    </div>
  );
}

/**
 * What the run's model scorers cost (design-ux #75, revision 6): spent, the
 * limit it stops at, and the calls whose cost is not known, with a meter and a
 * notice when the limit is reached or the cost cannot be settled. A run of
 * checks has no cost and says so in one line.
 */
function CostSection({ batch }: { readonly batch: EvaluationBatch }) {
  const { translate } = useI18n();
  const money = useMoney();
  if (!hasModelScorer(batch)) {
    return (
      <p className="text-sm text-foreground/70" data-testid="evaluation-cost">
        {translate("library.evaluation.cost.checksOnly")}
      </p>
    );
  }
  const budget = batch.budget;
  const detail = costDetail(budget);
  const spent = money(budget.settledUsd);
  const limit = budget.limitUsd === null ? null : money(budget.limitUsd);
  const unknown = budget.unknownCount;
  // An unknown cost needs no line here: "At least" says it and the third tile counts the calls.
  const spentDetail = detail === "unknown"
    ? undefined
    : detail === "partly"
    ? translate("library.evaluation.cost.spent.partly", {
      amount: money(budget.estimatedUsd),
    })
    : translate(`library.evaluation.cost.spent.${detail}` as const);
  const meterText = limit === null
    ? ""
    : budget.status === "unsettled"
    ? translate("library.evaluation.cost.meter.unsettled")
    : budget.status === "exhausted"
    ? translate("library.evaluation.cost.meter.exhausted")
    : translate("library.evaluation.cost.meter.within", {
      left: money(
        subtractDecimalStrings(budget.limitUsd ?? "0", budget.settledUsd),
      ),
    });
  return (
    <Card className="px-6" data-testid="evaluation-cost">
      <h2 className="m-0 flex items-center gap-1 text-base font-medium">
        {translate("library.evaluation.cost.title")}
        <HelpTip label={translate("library.evaluation.cost.helpLabel")}>
          {translate("library.evaluation.cost.help")}
        </HelpTip>
      </h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatTile
          detail={spentDetail}
          label={translate("library.evaluation.cost.spent.label")}
          value={unknown > 0
            ? translate("library.evaluation.cost.spent.atLeast", {
              amount: spent,
            })
            : spent}
        />
        <StatTile
          detail={limit === null
            ? translate("library.evaluation.cost.limit.noneDetail")
            : translate("library.evaluation.cost.limit.detail")}
          label={translate("library.evaluation.cost.limit.label")}
          value={limit ?? translate("library.evaluation.cost.limit.none")}
        />
        <StatTile
          detail={unknown > 0
            ? translate("library.evaluation.cost.unknown.detail")
            : translate("library.evaluation.cost.unknown.noneDetail")}
          label={translate("library.evaluation.cost.unknown.label")}
          value={unknown > 0
            ? translate("library.evaluation.cost.unknown.value", {
              count: unknown,
            })
            : translate("library.evaluation.cost.unknown.none")}
        />
      </div>
      {limit !== null && Number(budget.limitUsd) > 0
        ? (
          <div className="flex flex-col gap-2">
            <UsageMeter
              label={translate("library.evaluation.cost.meter.label")}
              limit={Number(budget.limitUsd)}
              state={budget.status === "exhausted" ||
                  budget.status === "unsettled"
                ? "warning"
                : "ok"}
              value={Number(budget.settledUsd)}
              valueText={meterText}
            />
            <p className="text-xs text-foreground/70">{meterText}</p>
          </div>
        )
        : null}
      {limit !== null && budget.status === "unsettled"
        ? (
          <div data-testid="evaluation-cost-notice">
            <ArtifactNotice tone="warning">
              <div className="flex flex-col gap-0">
                <p className="text-sm">
                  {translate("library.evaluation.cost.unsettled.title")}
                </p>
                <p className="text-xs text-foreground/70">
                  {translate("library.evaluation.cost.unsettled.body")}
                </p>
              </div>
            </ArtifactNotice>
          </div>
        )
        : null}
      {limit !== null && budget.status === "exhausted"
        ? (
          <div data-testid="evaluation-cost-notice">
            <ArtifactNotice tone="warning">
              <div className="flex flex-col gap-0">
                <p className="text-sm">
                  {translate("library.evaluation.cost.exhausted.title")}
                </p>
                <p className="text-xs text-foreground/70">
                  {translate("library.evaluation.cost.exhausted.body")}
                </p>
              </div>
            </ArtifactNotice>
          </div>
        )
        : null}
    </Card>
  );
}

/**
 * A model's opinion on a sample of the test cases, reported apart: it never
 * counts toward the quality gate. Its results are not in the Results list; they
 * open here, and are read only once the person opens them.
 */
function SampledSection(
  { batch, live, scorerLine }: {
    readonly batch: EvaluationBatch;
    readonly live: boolean;
    readonly scorerLine: (result: EvaluationBatchResult) => string;
  },
) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const [opened, setOpened] = useState(false);
  const report = batch.optionalReport;
  const read = useInfiniteQuery({
    ...evaluationResultsQueryOptions(
      api,
      scope,
      batch.id,
      undefined,
      live,
      50,
      false,
    ),
    enabled: Boolean(scope.organizationId) && opened && report !== null &&
      report.total > 0,
  });
  if (report === null) return null;
  const groups = groupByCase(
    read.data?.pages.flatMap((page) => page.items) ?? [],
  );
  return (
    <Card className="px-6" data-testid="evaluation-sampled">
      <h2 className="m-0 flex items-center gap-1 text-base font-medium">
        {translate("library.evaluation.sampled.title")}
        <HelpTip
          label={translate("library.evaluation.sampled.helpLabel")}
        >
          {translate("library.evaluation.sampled.help")}
        </HelpTip>
      </h2>
      <div className="flex flex-wrap items-center gap-4">
        {(["passed", "failed", "unknown", "unrun"] as const).map((id) => (
          <p className="text-sm" key={id}>
            {translate(`library.evaluation.sampled.${id}` as const, {
              count: report[id],
            })}
          </p>
        ))}
      </div>
      <p className="text-sm text-foreground/70">
        {translate("library.evaluation.sampled.note")}
      </p>
      {report.total > 0
        ? (
          <details
            className="group flex flex-col"
            data-testid="evaluation-sampled-results"
            onToggle={(event) => setOpened(event.currentTarget.open)}
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
              <span>
                {translate("library.evaluation.sampled.show", {
                  count: report.total,
                })}
              </span>
              <ChevronDownIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground transition-transform group-open:rotate-180"
              />
            </summary>
            {read.isError
              ? (
                <FailedState
                  body={translate("library.error.description")}
                  onRetry={() => void read.refetch()}
                  retryLabel={translate("library.evaluation.error.retry")}
                  title={translate("library.evaluation.results.error")}
                />
              )
              : read.isPending
              ? (
                <LoadingArea>
                  <LoadingRows
                    label={translate("library.evaluation.sampled.loading")}
                  />
                </LoadingArea>
              )
              : groups.length === 0
              ? (
                <EmptyState
                  body={translate("library.evaluation.sampled.emptyBody")}
                  title={translate("library.evaluation.sampled.empty")}
                />
              )
              : (
                <div
                  className="flex flex-col gap-0"
                  aria-label={translate("library.evaluation.sampled.listLabel")}
                  role="list"
                >
                  {groups.map((group) => (
                    <div
                      data-case={group.caseId}
                      key={group.caseId}
                      role="listitem"
                    >
                      <StackedRow title={group.caseName} titleLines="wrap">
                        <div className="flex flex-col gap-2">
                          {group.results.map((result) => (
                            <p
                              className="text-xs text-foreground/70"
                              key={result.id}
                            >
                              {scorerLine(result)}
                            </p>
                          ))}
                        </div>
                      </StackedRow>
                    </div>
                  ))}
                </div>
              )}
            {read.hasNextPage
              ? (
                <Button
                  disabled={read.isFetchingNextPage}
                  onClick={() => void read.fetchNextPage()}
                  variant="outline"
                >
                  {read.isFetchingNextPage
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("library.evaluation.results.more")}
                </Button>
              )
              : null}
          </details>
        )
        : null}
    </Card>
  );
}

/**
 * One run of the Evaluations tab (design-ux #75, revision 4): its quality
 * gate, its results by test case and scorer with their attempts, what it used,
 * and a Stop button while it is waiting or running. Comparing with another run
 * is a later slice. The page reads again every ten seconds while the run is live.
 */
export function EvaluationRunPage({ batchId }: { readonly batchId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const run = useQuery(evaluationBatchQueryOptions(api, scope, batchId));
  const refuses = useAccessRefusal();
  const named = useBuiltInNames();
  const batch = run.data && named(run.data);
  const live = batch !== undefined && evaluationBatchIsLive(batch.state);
  const [filter, setFilter] = useState<ResultFilter | null>(null);
  const [stopping, setStopping] = useState(false);
  const [picking, setPicking] = useState(false);
  const [againFor, setAgainFor] = useState<string | null>(null);
  useEffect(() => {
    setAgainFor(null);
  }, [batchId]);
  const offline = useConnectivity() === "offline";
  const [stopFailure, setStopFailure] = useState<"changed" | "failed" | null>(
    null,
  );
  const [openAttempts, setOpenAttempts] = useState<ReadonlySet<string>>(
    new Set(),
  );
  // One chip can hold two server states (a result that could not be scored
  // is an error or was never scored): both are read, errors first, and shown
  // as one list.
  const wanted = filter === null ? [undefined] : statesOfFilter(filter);
  const ready = Boolean(scope.organizationId) && batch !== undefined;
  const firstRead = useInfiniteQuery({
    ...evaluationResultsQueryOptions(
      api,
      scope,
      batchId,
      wanted[0],
      live,
      50,
      true,
    ),
    enabled: ready,
  });
  // The second state is read only once the first has no more pages, so errors
  // come first and "Show more" never lands rows between ones already on screen.
  // A read that has not answered yet has no next page either, hence isSuccess.
  const firstDone = firstRead.isSuccess && !firstRead.hasNextPage;
  const secondRead = useInfiniteQuery({
    ...evaluationResultsQueryOptions(
      api,
      scope,
      batchId,
      wanted[1] ?? "unscored",
      live,
      50,
      true,
    ),
    enabled: ready && wanted.length > 1 && firstDone,
  });
  const reads = wanted.length > 1 ? [firstRead, secondRead] : [firstRead];
  const items = reads.flatMap((read) =>
    read.data?.pages.flatMap((page) => page.items) ?? []
  );
  const results = {
    items,
    isError: reads.some((read) => read.isError),
    // The second read waits on the first. While it loads and nothing is on
    // screen yet, the page is still loading: it must not say "no results".
    // Once rows are showing, they stay and the rest joins them.
    isPending: firstRead.isPending ||
      (wanted.length > 1 && firstDone && secondRead.isPending &&
        items.length === 0),
    hasNextPage: reads.some((read) => read.hasNextPage),
    retry: () => {
      for (const read of reads) if (read.isError) void read.refetch();
    },
    isFetchingNextPage: reads.some((read) => read.isFetchingNextPage),
    fetchNextPage: () => {
      const next = reads.find((read) => read.hasNextPage);
      return next?.fetchNextPage();
    },
  };
  const organizationId = scope.organizationId as string;

  const stop = useMutation({
    mutationKey: ["evaluationBatches.cancel"],
    mutationFn: async (current: EvaluationBatch) => {
      const result = await api.cancelEvaluationBatch({
        organizationId,
        id: current.id,
        version: current.version,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const canStop =
    access.data?.capabilities.includes("evaluationRun:write") === true;
  const [measureFailed, setMeasureFailed] = useState(false);
  const measure = useMutation({
    mutationKey: ["evaluationBatches.run"],
    mutationFn: async (current: EvaluationBatch) => {
      const result = await api.runEvaluationBatch({
        organizationId,
        id: current.id,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onMutate: () => setMeasureFailed(false),
    onError: () => setMeasureFailed(true),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["protected"] }),
  });

  const when = (iso: string, withTime = false) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      ...(withTime ? { timeStyle: "short" as const } : {}),
      timeZone,
    }).format(new Date(iso));
  const words = (entry: Words) => translate(entry.key, entry.values);

  const breadcrumbs = (
    <ShellSlot name="breadcrumbs">
      <Breadcrumbs
        aria-label={translate("shell.navigation.breadcrumb")}
        items={[
          {
            href: "/library?tab=evaluations",
            label: translate("library.title"),
          },
          {
            label: batch === undefined
              ? translate("library.evaluation.back")
              : words(pinTitle(batch.candidate, batch.candidateDefinition)),
          },
        ]}
      />
    </ShellSlot>
  );
  const heading = (
    <LibraryHero
      title={translate("library.evaluation.back")}
    />
  );
  const back = () =>
    void navigate({ to: "/library", search: { tab: "evaluations" } });

  if (run.isPending) {
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="evaluation-page" variant="wide">
          {heading}
          <LoadingArea page>
            <LoadingRows label={translate("library.evaluation.loading")} />
          </LoadingArea>
        </SettingsContent>
      </>
    );
  }
  if (run.isError || batch === undefined) {
    const status = failureStatus(run.error);
    const refused = run.isError && refuses(run.error);
    const missing = !refused && status === 404;
    return (
      <>
        {breadcrumbs}
        <SettingsContent data-testid="evaluation-page" variant="wide">
          {heading}
          {refused
            ? <ListNoAccess page={translate("library.title")} />
            : missing
            ? (
              <EmptyState
                action={
                  <Button onClick={back} variant="outline">
                    {translate("library.evaluation.back")}
                  </Button>
                }
                body={translate("library.evaluation.notFound.description")}
                title={translate("library.evaluation.notFound.title")}
              />
            )
            : (
              <FailedState
                body={translate(
                  asyncKindForError(run.error) === "offline"
                    ? "library.offlineDescription"
                    : "library.error.description",
                )}
                kind={asyncKindForError(run.error) === "offline"
                  ? "offline"
                  : "server-error"}
                onRetry={() => void run.refetch()}
                retryLabel={translate("library.evaluation.error.retry")}
                title={translate(
                  asyncKindForError(run.error) === "offline"
                    ? "library.offlineTitle"
                    : "library.evaluation.error.title",
                )}
              />
            )}
        </SettingsContent>
      </>
    );
  }

  const badge = runBadge(batch);
  const gate = gateCard(batch);
  const setName = batch.datasetName;
  const candidateTo = candidateLink(batch.candidate);
  const lines = countLines(batch.counts);
  const chips = stateChips(batch.counts);
  const groups = groupByCase(results.items);
  const filterLabel = translate("library.evaluation.filter.label");
  const filterOptions = [
    {
      label: translate("library.evaluation.filter.all"),
      value: "",
    },
    ...chips.map((chip) => ({
      label: translate("library.evaluation.filter.chip", {
        state: translate(`library.evaluation.state.${chip.state}` as const),
        count: chip.count,
      }),
      value: chip.state,
    })),
  ];
  const chooseFilter = (value: string) =>
    setFilter(chips.find((chip) => chip.state === value)?.state ?? null);
  const filterControl = phone
    ? (
      <Combobox
        appearance="filter"
        label={filterLabel}
        name="evaluation-filter"
        onChange={(event) => chooseFilter(event.target.value)}
        options={filterOptions.map((option) => ({
          label: translate("library.evaluation.filter.show", {
            choice: option.label,
          }),
          value: option.value,
        }))}
        value={filter ?? ""}
      />
    )
    : (
      <FilterChoices
        label={filterLabel}
        name="evaluation-filter"
        onChange={chooseFilter}
        options={filterOptions}
        value={filter ?? ""}
      />
    );
  const repeatsByCase = new Map(
    groups.map((group) => [group.caseId, repeatSummaries(group.results)]),
  );
  const scorerName = (id: string) =>
    batch.scorers.find((scorer) => scorer.scorerId === id)?.slug ??
      id.slice(0, 8);
  const baseline = batch.baseline === null
    ? null
    : words(pinTitle(batch.baseline, batch.baselineDefinition));

  const modelScorers = new Set(
    batch.scorers
      .filter((scorer) => scorer.evaluatorType === "model")
      .map((scorer) => scorer.scorerId),
  );
  const scorerLine = (result: EvaluationBatchResult) => {
    const base = scorerName(result.scorerId);
    const scorer = result.repetition > 1
      ? translate("library.evaluation.result.scorerRepetition", {
        scorer: base,
        n: result.repetition,
      })
      : base;
    const text = words(
      resultWords(result, live, modelScorers.has(result.scorerId)),
    );
    return result.score === null
      ? translate("library.evaluation.result.line", { scorer, words: text })
      : translate("library.evaluation.result.lineScore", {
        scorer,
        words: text,
        score: result.score.toLocaleString(locale, {
          maximumFractionDigits: 2,
        }),
      });
  };

  // Unmeasured results in several states: one sentence says where they are.
  const gateBody = translate(gate.body.key, {
    ...gate.body.values,
    ...(gate.spread === null ? {} : {
      states: new Intl.ListFormat(locale, {
        style: "long",
        type: "conjunction",
      })
        .format(
          gate.spread.map((entry) =>
            translate("library.evaluation.gate.spreadItem", {
              state: translate(
                `library.evaluation.state.${entry.state}` as const,
              ),
              count: entry.count,
            })
          ),
        ),
    }),
  });
  const showButton = gate.show === null ? null : (
    <Button
      variant="outline"
      onClick={() => setFilter(gate.show?.state ?? null)}
    >
      {translate("library.evaluations.gate.show", { count: gate.show.count })}
    </Button>
  );

  const stopDialog = stopping
    ? (
      <ArtifactAlertDialog
        busy={stop.isPending}
        open
        onOpenChange={(next) => {
          if (!next && !stop.isPending) setStopping(false);
        }}
        title={translate("library.evaluation.stop.title")}
        cancelAction={
          <Button
            variant="outline"
            disabled={stop.isPending}
            onClick={() => setStopping(false)}
          >
            {translate("library.evaluation.stop.keep")}
          </Button>
        }
        confirmAction={
          <Button
            variant="default"
            disabled={stop.isPending}
            onClick={() => {
              setStopFailure(null);
              stop.mutateAsync(batch).then(
                () => {
                  setStopping(false);
                  focusAfterPaint(() => document.querySelector("main"));
                },
                (error) => {
                  const status = failureStatus(error);
                  setStopFailure(
                    status === 409 || status === 412 ? "changed" : "failed",
                  );
                  if (status === 409 || status === 412) setStopping(false);
                },
              );
            }}
          >
            {stop.isPending
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("library.evaluation.stop.confirm")}
          </Button>
        }
      >
        <div className="flex flex-col gap-2">
          <p className="text-sm">{translate("library.evaluation.stop.body")}</p>
          {stopFailure === "failed"
            ? (
              <ArtifactNotice tone="error">
                {translate("library.evaluation.stop.error")}
              </ArtifactNotice>
            )
            : null}
        </div>
      </ArtifactAlertDialog>
    )
    : null;

  const stopButton = live && canStop
    ? (
      <Button variant="outline" onClick={() => setStopping(true)}>
        {translate("library.evaluation.stop.button")}
      </Button>
    )
    : null;
  const againButton = canStop
    ? (
      <Button
        data-testid={RUN_AGAIN_OPENER}
        variant="outline"
        disabled={offline}
        onClick={() => setAgainFor(batch.id)}
      >
        {translate("library.evaluation.again")}
      </Button>
    )
    : null;
  const compareButton = (
    <Button
      data-testid={COMPARE_OPENER}
      variant="outline"
      onClick={() => setPicking(true)}
    >
      {translate("library.compare.button")}
    </Button>
  );
  const unstarted = batch.state === "queued" && batch.measuredCount === 0;
  const waiting = pendingMeasurements(batch);
  const partial = !unstarted && batch.measuredCount > 0 && waiting > 0;
  const measureButton = (label: string) => (
    <Button
      data-testid="evaluation-measure"
      disabled={measure.isPending}
      onClick={() => measure.mutate(batch)}
      type="button"
      variant="outline"
    >
      {measure.isPending
        ? <Loader2Icon aria-hidden="true" className="animate-spin" />
        : null}
      {label}
    </Button>
  );
  const measuringNotice = unstarted || partial
    ? (
      <div className="flex flex-col gap-2" data-testid="evaluation-measuring">
        <ArtifactNotice
          tone={unstarted ? "warning" : "information"}
          action={canStop
            ? measureButton(
              unstarted
                ? translate("library.evaluation.measureStart")
                : translate("library.evaluation.measureNext", {
                  count: nextBatchSize(waiting),
                }),
            )
            : undefined}
        >
          {unstarted
            ? (
              <div className="flex flex-col gap-0">
                <p className="text-sm">
                  {translate("library.evaluation.notStarted")}
                </p>
                {canStop ? null : (
                  <p className="text-xs text-foreground/70">
                    {translate("library.evaluation.notStarted.who")}
                  </p>
                )}
              </div>
            )
            : translate("library.evaluation.partial", {
              done: batch.measuredCount,
              total: batch.requiredCount,
            })}
        </ArtifactNotice>
        {measureFailed
          ? (
            <p className="text-sm text-destructive" role="alert">
              {translate("library.evaluation.measureFailed")}
            </p>
          )
          : null}
      </div>
    )
    : null;
  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {againButton}
      {compareButton}
      {stopButton}
    </div>
  );

  return (
    <>
      {breadcrumbs}
      {againFor === batch.id
        ? (
          <EvaluationStartDialog
            from={batch}
            onClose={() => {
              setAgainFor(null);
              focusAfterPaint(() =>
                document.querySelector(`[data-testid="${RUN_AGAIN_OPENER}"]`)
              );
            }}
          />
        )
        : null}
      <EvaluationComparePicker
        current={batch}
        onOpenChange={setPicking}
        open={picking}
      />
      <SettingsContent data-testid="evaluation-page" variant="wide">
        <LibraryHero
          title={words(pinTitle(batch.candidate, batch.candidateDefinition))}
          lead={
            <div className="flex flex-col gap-2">
              <p className="text-sm text-foreground/70">
                {translate("library.evaluation.measuredOn", { set: setName })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  data-tone={badge.tone}
                  variant={BADGE_VARIANT[badge.tone]}
                >
                  {words(badge.words)}
                </Badge>
              </div>
            </div>
          }
          actions={headerActions}
        />
        {stopFailure === "changed"
          ? (
            <ArtifactNotice tone="information">
              {translate("library.evaluation.changed")}
            </ArtifactNotice>
          )
          : null}
        {measuringNotice}
        <div className="flex flex-col gap-6">
          <Notice
            data-testid="evaluation-gate"
            tone={NOTICE_TONE[gate.tone]}
            action={phone || gate.show === null ? undefined : showButton}
          >
            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-0">
                <p className="text-sm">{words(gate.title)}</p>
                <p className="text-xs text-foreground/70">{gateBody}</p>
              </div>
              {phone && gate.show !== null ? showButton : null}
            </div>
          </Notice>

          <Card className="px-6" data-testid="evaluation-results">
            <h2 className="m-0 flex items-center gap-1 text-base font-medium">
              {translate("library.evaluation.results.title")}
            </h2>
            <div className="flex flex-wrap items-center gap-4">
              {lines.map((line) => (
                <p className="text-sm" key={line.id}>
                  {translate(`library.evaluation.count.${line.id}` as const, {
                    count: line.count,
                  })}
                </p>
              ))}
            </div>
            <p className="text-sm text-foreground/70">
              {translate("library.evaluation.results.summary", {
                measured: batch.measuredCount,
                required: batch.requiredCount,
              })}
            </p>
            {batch.report.passedOfAttempted === null ||
                batch.report.attempted >= batch.requiredCount
              ? null
              : (
                <p
                  className="text-sm text-foreground/70"
                  data-testid="evaluation-attempted-rate"
                >
                  {translate("library.evaluation.results.attemptedRate", {
                    rate: Math.round(batch.report.passedOfAttempted * 100),
                    attempted: batch.report.attempted,
                  })}
                </p>
              )}
            {batch.report.interrupted > 0
              ? (
                <p
                  className="text-sm text-foreground/70"
                  data-testid="evaluation-interrupted"
                >
                  {translate("library.evaluation.results.interruptedLine", {
                    interrupted: batch.report.interrupted,
                    recovered: batch.report.recovered,
                  })}
                </p>
              )
              : null}
            {chips.length > 0 ? filterControl : null}
            {results.isError
              ? (
                <FailedState
                  body={translate("library.error.description")}
                  onRetry={results.retry}
                  retryLabel={translate("library.evaluation.error.retry")}
                  title={translate("library.evaluation.results.error")}
                />
              )
              : results.isPending
              ? (
                <LoadingArea>
                  <LoadingRows
                    label={translate("library.evaluation.results.loading")}
                  />
                </LoadingArea>
              )
              : groups.length === 0
              ? (
                <EmptyState
                  body={translate("library.evaluation.results.emptyBody")}
                  title={translate("library.evaluation.results.empty")}
                />
              )
              : (
                <div
                  className="flex flex-col gap-0"
                  aria-label={translate("library.evaluation.results.title")}
                  role="list"
                >
                  {groups.map((group) => (
                    <div
                      data-case={group.caseId}
                      key={group.caseId}
                      role="listitem"
                    >
                      <StackedRow
                        title={group.caseName}
                        titleLines="wrap"
                      >
                        <div className="flex flex-col gap-2">
                          {group.results.map((result, index) => (
                            <div
                              className="flex flex-col gap-0"
                              key={result.id}
                            >
                              {repeatsByCase.get(group.caseId)!.has(
                                  result.scorerId,
                                ) &&
                                  group.results.findIndex((other) =>
                                      other.scorerId === result.scorerId
                                    ) === index
                                ? (
                                  <p className="text-xs text-foreground/70">
                                    {translate(
                                      "library.evaluation.repeats.summary",
                                      {
                                        scorer: scorerName(result.scorerId),
                                        passed:
                                          repeatsByCase.get(group.caseId)!.get(
                                            result.scorerId,
                                          )!
                                            .passed,
                                        n: repeatsByCase.get(group.caseId)!.get(
                                          result.scorerId,
                                        )!.total,
                                      },
                                    )}
                                  </p>
                                )
                                : null}
                              <p className="text-xs text-foreground/70">
                                {scorerLine(result)}
                              </p>
                              {result.attemptCount > 1
                                ? (
                                  <div className="flex flex-col gap-2">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Button
                                        aria-expanded={openAttempts.has(
                                          result.id,
                                        )}
                                        onClick={() =>
                                          setOpenAttempts((current) => {
                                            const next = new Set(current);
                                            if (!next.delete(result.id)) {
                                              next.add(result.id);
                                            }
                                            return next;
                                          })}
                                        variant="ghost"
                                      >
                                        {translate(
                                          openAttempts.has(result.id)
                                            ? "library.evaluation.attempts.hide"
                                            : "library.evaluation.attempts.toggle",
                                          { count: result.attemptCount },
                                        )}
                                      </Button>
                                    </div>
                                    {openAttempts.has(result.id)
                                      ? (
                                        <Attempts
                                          resultId={result.id}
                                          scorer={scorerName(result.scorerId)}
                                        />
                                      )
                                      : null}
                                  </div>
                                )
                                : null}
                            </div>
                          ))}
                        </div>
                      </StackedRow>
                    </div>
                  ))}
                </div>
              )}
            {results.hasNextPage
              ? (
                <Button
                  disabled={results.isFetchingNextPage}
                  onClick={() => void results.fetchNextPage()}
                  variant="outline"
                >
                  {results.isFetchingNextPage
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("library.evaluation.results.more")}
                </Button>
              )
              : null}
          </Card>

          <CostSection batch={batch} />

          <SampledSection batch={batch} live={live} scorerLine={scorerLine} />

          <Card className="px-6" data-testid="evaluation-used">
            <h2 className="m-0 flex items-center gap-1 text-base font-medium">
              {translate("library.evaluation.used.title")}
            </h2>
            <DescriptionList labels="quiet">
              <DescriptionItem
                title={translate("library.evaluation.used.measured")}
                description={candidateTo === null
                  ? words(pinTitle(batch.candidate, batch.candidateDefinition))
                  : (
                    <InlineLink
                      href={candidateTo.href}
                      onClick={(event) => {
                        if (
                          event.defaultPrevented || event.button !== 0 ||
                          event.metaKey || event.ctrlKey || event.shiftKey ||
                          event.altKey
                        ) return;
                        event.preventDefault();
                        void navigate(candidateTo);
                      }}
                    >
                      {words(
                        pinTitle(batch.candidate, batch.candidateDefinition),
                      )}
                    </InlineLink>
                  )}
              />
              {baseline === null ? null : (
                <DescriptionItem
                  title={translate("library.evaluation.used.comparedWith")}
                  description={baseline}
                />
              )}
              <DescriptionItem
                title={translate("library.evaluation.used.testCases")}
                description={translate(
                  "library.evaluation.used.testCasesValue",
                  {
                    set: setName,
                    cases: batch.caseCount,
                    date: when(batch.createdAt),
                  },
                )}
              />
              <DescriptionItem
                title={translate("library.evaluation.used.scorers")}
                description={batch.scorers.filter((scorer) => scorer.required)
                  .map((scorer) =>
                    translate("library.evaluation.used.scorerValue", {
                      slug: scorer.slug,
                      revision: scorer.scorerRevision,
                    })
                  ).join("; ")}
              />
              {sampledScorers(batch).length === 0 ? null : (
                <DescriptionItem
                  title={translate("library.evaluation.used.sampled")}
                  description={sampledScorers(batch).map((scorer) =>
                    translate("library.evaluation.used.sampledValue", {
                      slug: scorer.slug,
                      revision: scorer.scorerRevision,
                    })
                  ).join("; ")}
                />
              )}
              <DescriptionItem
                title={translate("library.evaluation.used.rule")}
                description={batch.gate.rule}
              />
            </DescriptionList>
          </Card>
        </div>
      </SettingsContent>
      {stopDialog}
    </>
  );
}
const RUN_AGAIN_OPENER = "evaluation-run-again";
