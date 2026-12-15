import type { ReactNode } from "react";
import {
  CursorControls,
  DataTable,
  type DataTableColumn,
  type MenuItem,
  SegmentedBar,
  StatTile,
} from "@bakery/ui";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineLink } from "@/components/ui/inline-link";
import { FormField } from "@/components/form-field";
import { HelpTip } from "@/components/help-tip";
import { LoadFailedState } from "@/components/load-failed";
import { cn } from "@/lib/utils";
import { MenuPicker } from "./MenuPicker.tsx";
import { formatDate, formatNumber } from "@bakery/i18n";
import { DeliveryChart } from "./delivery/DeliveryChart.tsx";
import { NoAccess } from "../app/no-access.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type ChartPoint,
  type DeliveryShow,
  durationWords,
  type Figure,
  type Freshness,
  isDeliveryShow,
  type LeadTime,
  type RecordRow,
  ruleKey,
  type SizeAndQuality,
  type TimePartId,
} from "./delivery/delivery-display.ts";
import {
  DELIVERY_PERIODS,
  type DeliveryPeriod,
  type DeliveryPeriodProblem,
  isDeliveryPeriod,
} from "./delivery/delivery-window.ts";
import {
  LoadFailed,
  LoadingArea,
  /** The measurement revision the rows were counted under, for the rule line. */
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

export type DeliveryRepository = {
  readonly id: string;
  readonly name: string;
};

export type DeliveryRecords = {
  readonly status: "loading" | "error" | "ready";
  readonly rows: readonly RecordRow[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly revision: string | null;
};

/** Records the reader may not open; the line shows only above zero. */
export type DeliveryScreenProps = {
  readonly state:
    | "loading"
    | "error"
    | "ready"
    | "noRepository"
    | "emptyPeriod"
    /** The window the figures were asked for, for the empty-period sentence. */
    | "badPeriod"
    | "noAccess";
  readonly figures: Readonly<Record<(typeof FIGURES)[number]["show"], Figure>>;
  readonly freshness: Freshness | null;
  readonly offline: boolean;
  readonly lastUpdated: string | null;
  readonly quality: SizeAndQuality;
  /** How long tasks took and where the time went; null when no task was delivered. */
  readonly hiddenCount: number;
  readonly repositories: readonly DeliveryRepository[];
  readonly repositoryId: string | null;
  readonly repositoryNotFound: boolean;
  readonly period: DeliveryPeriod;
  readonly periodProblem: DeliveryPeriodProblem | null;
  readonly custom: { readonly from: string; readonly to: string };
  /** Admins are sent to reconnect; everyone else is told who can. */
  readonly window: { readonly from: Date; readonly to: Date };
  readonly show: DeliveryShow | null;
  readonly missingOnly: boolean;
  readonly records: DeliveryRecords;
  readonly regions: Readonly<
    Record<"counts" | "quality" | "time", "loading" | "ready">
  >;
  readonly leadTime: LeadTime | null;
  readonly chart: {
    readonly status: "loading" | "error" | "ready";
    readonly points: readonly ChartPoint[];
    readonly resolution: "day" | "week";
    readonly to: string;
  };
  readonly canReconnect: boolean;
  readonly reconnectHref: string;
  readonly connectHref: string;
  readonly taskHref: (taskId: string) => string;
  readonly onRepositoryChange: (id: string | null) => void;
  readonly onPeriodChange: (period: DeliveryPeriod) => void;
  readonly onCustomChange: (range: { from: string; to: string }) => void;
  readonly onShow: (show: DeliveryShow | null) => void;
  readonly onShowUncounted: () => void;
  readonly onMissingOnly: (on: boolean) => void;
  readonly onLoadMore: () => void;
  readonly onRetryRecords: () => void;
  readonly onRetryChart: () => void;
  readonly onRetry: () => void;
  readonly onRefresh: () => void;
  readonly onShowLast30Days: () => void;
  readonly onNavigate: (href: string) => void;
};

const PERIOD_KEYS = {
  last7: "delivery.period.last7",
  last30: "delivery.period.last30",
  thisMonth: "delivery.period.thisMonth",
  custom: "delivery.period.custom",
} as const satisfies Record<DeliveryPeriod, string>;

const PERIOD_NOTICE_ID = "delivery-period-problem";

const PERIOD_PROBLEMS = {
  missingFrom: { message: "delivery.period.missingFrom", fields: ["from"] },
  missingTo: { message: "delivery.period.missingTo", fields: ["to"] },
  missingBoth: {
    message: "delivery.period.missingBoth",
    fields: ["from", "to"],
  },
  reversed: { message: "delivery.period.reversed", fields: ["to"] },
  tooLong: { message: "delivery.period.tooLong", fields: ["from", "to"] },
} as const satisfies Record<DeliveryPeriodProblem, unknown>;

function periodFieldState(
  problem: DeliveryPeriodProblem | null,
  field: "from" | "to",
) {
  const faulty = problem !== null &&
    (PERIOD_PROBLEMS[problem].fields as readonly string[]).includes(field);
  return faulty
    ? { "aria-invalid": true, "aria-describedby": PERIOD_NOTICE_ID }
    : {};
}

const FIGURES = [
  {
    show: "merged",
    label: "delivery.figure.merged.label",
    detail: "delivery.figure.merged.detail",
    help: "delivery.figure.merged.help",
  },
  {
    show: "tasks",
    label: "delivery.figure.tasks.label",
    detail: "delivery.figure.tasks.detail",
    help: "delivery.figure.tasks.help",
  },
  {
    show: "open",
    label: "delivery.figure.open.label",
    detail: "delivery.figure.open.detail",
    help: "delivery.figure.open.help",
  },
  {
    show: "closed",
    label: "delivery.figure.closed.label",
    detail: "delivery.figure.closed.detail",
    help: "delivery.figure.closed.help",
  },
] as const;

const CHART_SERIES = [
  { show: "merged", label: "delivery.figure.merged.label" },
  { show: "opened", label: "delivery.chart.opened" },
  { show: "open", label: "delivery.figure.open.label" },
  { show: "closed", label: "delivery.figure.closed.label" },
  { show: "lines", label: "delivery.chart.lines" },
  { show: "tasks", label: "delivery.chart.tasks" },
] as const;

function showRecordsHeading() {
  const heading = document.getElementById("delivery-records-heading");
  if (heading === null) return;
  heading.scrollIntoView({ block: "start" });
  heading.focus({ preventScroll: true });
}

export function DeliveryScreen(props: DeliveryScreenProps) {
  const { translate } = useI18n();
  const { state } = props;

  if (state === "noAccess") {
    return (
      <div className="flex flex-col gap-8" data-testid="delivery-page">
        <DeliveryHeader />
        <NoAccess page={translate("delivery.title")} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8" data-testid="delivery-page">
      <DeliveryHeader />
      {state === "noRepository" ? null : <Filters {...props} />}
      {props.periodProblem !== null
        ? (
          <Notice id={PERIOD_NOTICE_ID} tone="warning">
            {translate(PERIOD_PROBLEMS[props.periodProblem].message)}
          </Notice>
        )
        : null}
      {state === "badPeriod" ? null : state === "error"
        ? (
          <LoadFailed
            action={
              <Button onClick={props.onRetry} variant="outline">
                {translate("delivery.retry")}
              </Button>
            }
            title={translate("delivery.error")}
          />
        )
        : state === "noRepository"
        ? (
          <Card>
            <Empty>
              <EmptyHeader>
                <h2 className="m-0 text-lg font-medium tracking-tight text-foreground">
                  {translate("delivery.empty.none.title")}
                </h2>
                <EmptyDescription>
                  {translate("delivery.empty.none.body")}
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button asChild>
                  <a
                    href={props.connectHref}
                    onClick={(event) => {
                      event.preventDefault();
                      props.onNavigate(props.connectHref);
                    }}
                  >
                    {translate("delivery.empty.none.action")}
                  </a>
                </Button>
              </EmptyContent>
            </Empty>
          </Card>
        )
        : <Ready {...props} />}
    </div>
  );
}

function DeliveryHeader() {
  const { translate } = useI18n();
  return (
    <header className="flex flex-col gap-2">
      <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
        {translate("delivery.title")}
      </h1>
      <p className="m-0 text-sm text-foreground/70">
        {translate("delivery.description")}
      </p>
    </header>
  );
}

const NOTICE_TONES = {
  warning: "border-warning/40",
  information: "border-primary/30",
  neutral: "",
} as const;

function Notice(
  { action, children, id, tone }: {
    readonly action?: ReactNode;
    readonly children: ReactNode;
    readonly id?: string;
    readonly tone: keyof typeof NOTICE_TONES;
  },
) {
  return (
    <Alert
      className={cn(NOTICE_TONES[tone])}
      data-tone={tone}
      id={id}
      role={tone === "neutral" ? "status" : "alert"}
    >
      <AlertDescription className="flex flex-col gap-3 text-foreground sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">{children}</div>
        {action === undefined ? null : <div className="shrink-0">{action}</div>}
      </AlertDescription>
    </Alert>
  );
}
function Filters(props: DeliveryScreenProps) {
  const { translate } = useI18n();
  const repository = props.repositories.find((r) =>
    r.id === props.repositoryId
  );
  const repositoryLabel = `${translate("delivery.repository")}: ${
    repository?.name ?? translate("delivery.repository.all")
  }`;
  const periodLabel = `${translate("delivery.period")}: ${
    translate(PERIOD_KEYS[props.period])
  }`;
  const repositoryItems: MenuItem[] = [
    {
      id: "all",
      label: translate("delivery.repository.all"),
      selected: props.repositoryId === null,
    },
    ...props.repositories.map((r) => ({
      id: r.id,
      label: r.name,
      selected: r.id === props.repositoryId,
    })),
  ];
  const periodItems: MenuItem[] = DELIVERY_PERIODS.map((choice) => ({
    id: choice,
    label: translate(PERIOD_KEYS[choice]),
    selected: choice === props.period,
  }));
  const picker = (
    label: string,
    word: string,
    items: MenuItem[],
    onSelect: (id: string) => void,
  ) => (
    <MenuPicker items={items} label={label} onSelect={onSelect} word={word} />
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {picker(
          repositoryLabel,
          translate("delivery.repository"),
          repositoryItems,
          (id) => props.onRepositoryChange(id === "all" ? null : id),
        )}
        {picker(
          periodLabel,
          translate("delivery.period"),
          periodItems,
          (id) => {
            if (isDeliveryPeriod(id)) props.onPeriodChange(id);
          },
        )}
      </div>
      {props.period === "custom"
        ? (
          <div className="flex flex-wrap items-end gap-2">
            <FormField
              htmlFor="delivery-from"
              label={translate("delivery.period.from")}
            >
              <Input
                {...periodFieldState(props.periodProblem, "from")}
                autoComplete="off"
                id="delivery-from"
                name="from"
                onChange={(event) =>
                  props.onCustomChange({
                    ...props.custom,
                    from: event.target.value,
                  })}
                type="date"
                value={props.custom.from}
              />
            </FormField>
            <FormField
              htmlFor="delivery-to"
              label={translate("delivery.period.to")}
            >
              <Input
                {...periodFieldState(props.periodProblem, "to")}
                autoComplete="off"
                id="delivery-to"
                name="to"
                onChange={(event) =>
                  props.onCustomChange({
                    ...props.custom,
                    to: event.target.value,
                  })}
                type="date"
                value={props.custom.to}
              />
            </FormField>
          </div>
        )
        : null}
    </div>
  );
}

function Ready(props: DeliveryScreenProps) {
  const { translate, locale, timeZone } = useI18n();
  const offline = useOffline();
  const nothingYet = [
    props.regions.counts,
    props.regions.quality,
    props.regions.time,
    props.chart.status,
    props.records.status,
  ].every((status) => status === "loading");
  const number = (value: number) => formatNumber(value, locale);
  const figureText = (figure: Figure) =>
    figure.kind === "value"
      ? number(figure.value)
      : translate("delivery.figure.unknown");

  if (props.state === "emptyPeriod") {
    const day = (date: Date) =>
      formatDate(date, locale, { dateStyle: "medium", timeZone });
    return (
      <>
        <FreshnessNotice {...props} />
        <OfflineLine {...props} />
        <Empty>
          <EmptyHeader>
            <h2 className="m-0 text-base font-medium text-foreground">
              {translate("delivery.empty.period.title")}
            </h2>
            <EmptyDescription>
              {translate("delivery.empty.period.body", {
                from: day(props.window.from),
                to: day(props.window.to),
              })}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={props.onShowLast30Days} variant="outline">
              {translate("delivery.empty.period.action")}
            </Button>
          </EmptyContent>
        </Empty>
      </>
    );
  }

  if (offline && nothingYet) {
    return (
      <OfflineRead
        message={translate("shell.states.areaOfflineDelivery")}
        page
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <FreshnessNotice {...props} />
      <OfflineLine {...props} />
      <Card className="px-6" data-testid="delivery-figures">
        <div className="flex flex-col gap-4">
          {props.regions.counts === "loading"
            ? (
              <LoadingArea>
                <div
                  aria-busy="true"
                  aria-label={translate("delivery.figures.loading")}
                  className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
                  data-testid="delivery-figures-loading"
                  role="status"
                >
                  {FIGURES.map((figure) => (
                    <Skeleton
                      className="motion-reduce:animate-none h-24 w-full"
                      key={figure.show}
                    />
                  ))}
                </div>
              </LoadingArea>
            )
            : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {FIGURES.map((figure) => {
                  const value = figureText(props.figures[figure.show]);
                  const label = translate(figure.label);
                  return (
                    <StatTile
                      action={{
                        label: translate("delivery.figure.show", {
                          label,
                          value,
                        }),
                        onSelect: () => {
                          const next = props.show === figure.show
                            ? null
                            : figure.show;
                          props.onShow(next);
                          if (next !== null) showRecordsHeading();
                        },
                        selected: props.show === figure.show,
                      }}
                      detail={props.figures[figure.show].kind === "unknown"
                        ? translate("delivery.figure.unknown.detail")
                        : translate(figure.detail)}
                      help={{ label, text: translate(figure.help) }}
                      key={figure.show}
                      label={label}
                      value={value}
                    />
                  );
                })}
              </div>
            )}
          {props.hiddenCount > 0
            ? (
              <p className="m-0 text-sm text-foreground/70">
                {translate("delivery.hidden", { count: props.hiddenCount })}
              </p>
            )
            : null}
        </div>
      </Card>
      <OverTime {...props} />
      <SizeAndQualitySection {...props} />
      {props.regions.time === "loading"
        ? <TimeLoading />
        : props.leadTime === null
        ? null
        : <TimeWent lead={props.leadTime} />}
      <RecordsSection {...props} figureText={figureText} />
    </div>
  );
}

function OfflineLine(props: DeliveryScreenProps) {
  const { translate } = useI18n();
  return props.offline && props.lastUpdated !== null
    ? (
      <p className="m-0 text-sm text-foreground/70">
        {translate("delivery.lastUpdated", { time: props.lastUpdated })}
      </p>
    )
    : null;
}

function PanelTitle(
  { action, children, id, tabIndex }: {
    readonly action?: ReactNode;
    readonly children: ReactNode;
    readonly id?: string;
    readonly tabIndex?: number;
  },
) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2
        className="m-0 text-base font-medium text-foreground outline-none"
        id={id}
        tabIndex={tabIndex}
      >
        {children}
      </h2>
      {action === undefined ? null : action}
    </div>
  );
}

function DetailRow(
  { label, children }: {
    readonly label: ReactNode;
    readonly children: ReactNode;
  },
) {
  return (
    <div className="flex flex-col gap-1 border-b py-2 last:border-b-0 sm:flex-row sm:gap-4">
      <dt className="text-sm font-medium text-foreground sm:w-1/3">{label}</dt>
      <dd className="m-0 min-w-0 text-sm sm:flex-1">{children}</dd>
    </div>
  );
}

function RegionLoading(
  { heading, label, testId }: {
    readonly heading: string;
    readonly label: string;
    readonly testId: string;
  },
) {
  const offline = useOffline();
  const title = <PanelTitle>{heading}</PanelTitle>;
  if (offline) {
    return (
      <Card className="px-6">
        <div className="flex flex-col gap-4">
          {title}
          <OfflineRead />
        </div>
      </Card>
    );
  }
  return (
    <Card className="px-6">
      <div
        aria-busy="true"
        aria-label={label}
        className="flex flex-col gap-4"
        data-testid={testId}
        role="status"
      >
        {title}
        <Skeleton className="motion-reduce:animate-none h-5 w-full" />
        <Skeleton className="motion-reduce:animate-none h-5 w-full" />
      </div>
    </Card>
  );
}

function TimeLoading() {
  const { translate } = useI18n();
  return (
    <RegionLoading
      heading={translate("delivery.time.heading")}
      label={translate("delivery.time.loading")}
      testId="delivery-time-loading"
    />
  );
}

function SizeAndQualitySection(props: DeliveryScreenProps) {
  const { translate } = useI18n();
  const { lines, uncounted } = props.quality;
  if (props.regions.quality === "loading") {
    return (
      <RegionLoading
        heading={translate("delivery.quality.heading")}
        label={translate("delivery.quality.loading")}
        testId="delivery-quality-loading"
      />
    );
  }
  return (
    <Card className="px-6" data-testid="delivery-quality">
      <div className="flex flex-col gap-4">
        <PanelTitle>{translate("delivery.quality.heading")}</PanelTitle>
        <dl className="m-0">
          <DetailRow
            label={
              <span className="inline-flex items-center gap-1">
                {translate("delivery.quality.lines.label")}
                <HelpTip label={translate("delivery.quality.lines.helpLabel")}>
                  {translate("delivery.quality.lines.help")}
                </HelpTip>
              </span>
            }
          >
            <p className="m-0 text-sm text-foreground">
              {lines === null
                ? translate("delivery.figure.unknown")
                : translate("delivery.quality.lines.value", {
                  lines: lines.total,
                  count: lines.pullRequests,
                })}
            </p>
          </DetailRow>
          {uncounted > 0
            ? (
              <DetailRow
                label={translate("delivery.quality.uncounted.label")}
              >
                <Button
                  aria-label={translate("delivery.quality.uncounted.action", {
                    count: uncounted,
                  })}
                  onClick={() => {
                    props.onShowUncounted();
                    showRecordsHeading();
                  }}
                  className="h-auto p-0"
                  variant="link"
                >
                  {translate("delivery.quality.uncounted.value", {
                    count: uncounted,
                  })}
                </Button>
              </DetailRow>
            )
            : null}
          <DetailRow
            label={translate("delivery.quality.openToMerge.label")}
          >
            /** * How long a task took, and where the time went. * * The bar's
            parts add up to the total. Time no record covers is its own hatched
            * part, "Not accounted for", and Blocked is one line under the bar
            while Bakery * keeps no history of it: unknown, never a part of zero
            width. */
            <p className="m-0 text-sm text-foreground">
              {translate("delivery.quality.openToMerge.unknown")}
            </p>
          </DetailRow>
        </dl>
      </div>
    </Card>
  );
}

function OverTime(props: DeliveryScreenProps) {
  const { translate, locale } = useI18n();
  const shown: DeliveryShow = props.show ?? "merged";
  const figure = CHART_SERIES.find((entry) => entry.show === shown)!;
  const series = props.chart;
  const day = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  const numberFormat = new Intl.NumberFormat(locale);
  const formatHours = (value: number) => {
    const words = durationWords(value);
    return translate(words.key, words.params);
  };
  return (
    <DeliveryChart
      hours={shown === "tasks"}
      label={translate(figure.label)}
      onRetry={props.onRetryChart}
      points={series.points}
      resolution={series.resolution}
      to={series.to}
      status={series.status}
      showMenu={
        <MenuPicker
          align="start"
          items={CHART_SERIES.map((entry) => ({
            id: entry.show,
            label: translate(entry.label),
            selected: entry.show === shown,
          }))}
          label={`${translate("delivery.chart.show")}: ${
            translate(figure.label)
          }`}
          onSelect={(id) => {
            if (isDeliveryShow(id)) props.onShow(id);
          }}
          word={translate("delivery.chart.show")}
        />
      }
      table={
        <DataTable
          caption={translate(figure.label)}
          captionHidden
          columns={[
            {
              id: "day",
              header: translate("delivery.chart.column.day"),
              cell: (point: ChartPoint) => day.format(new Date(point.at)),
            },
            {
              id: "value",
              header: translate(figure.label),
              align: "end" as const,
              cell: (point: ChartPoint) =>
                point.value === null
                  ? translate("delivery.chart.noData")
                  : shown === "tasks"
                  ? formatHours(point.value)
                  : numberFormat.format(point.value),
            },
          ]}
          emptyMessage={translate("delivery.chart.noData")}
          getRowKey={(point) => point.at}
          rows={[...series.points]}
        />
      }
    />
  );
}
const MIN_TASKS_TO_SUMMARISE = 5;

const PART_TONES: Readonly<
  Record<TimePartId, "first" | "second" | "third" | "fourth" | "unknown">
> = {
  agentWorking: "first",
  queue: "second",
  review: "third",
  person: "fourth",
  blocked: "fourth",
  unaccounted: "unknown",
};

function TimeWent({ lead }: { readonly lead: LeadTime }) {
  const { translate } = useI18n();
  const words = (hours: number) => {
    const text = durationWords(hours);
    return translate(text.key, text.params);
  };
  const tooFew = lead.count < MIN_TASKS_TO_SUMMARISE;
  const sentence = lead.point === "merge"
    ? translate("delivery.time.sentence.merge")
    : lead.point === "run"
    ? translate("delivery.time.sentence.run")
    : translate("delivery.time.sentence.mixed", {
      runs: lead.runCount,
      count: lead.count,
    });
  const parts = lead.parts.map((part) => ({
    id: part.id,
    label: translate(`delivery.time.part.${part.id}` as never),
    value: part.hours,
    tone: PART_TONES[part.id],
    detail: words(part.hours),
  }));
  const hasUnaccounted = lead.parts.some((part) => part.id === "unaccounted");
  return (
    <Card className="px-6" data-testid="delivery-time">
      <div className="flex flex-col gap-4">
        <PanelTitle
          action={
            <HelpTip label={translate("delivery.time.helpLabel")}>
              {translate("delivery.time.help")}
            </HelpTip>
          }
        >
          {translate("delivery.time.heading")}
        </PanelTitle>
        {tooFew
          ? (
            <p className="m-0 text-sm text-foreground">
              {translate("delivery.time.tooFew", { count: lead.count })}
            </p>
          )
          : (
            <div className="flex flex-wrap items-center gap-4">
              {lead.median === null
                ? null
                : (
                  <p className="m-0 text-sm text-foreground">
                    {translate("delivery.time.typical", {
                      time: words(lead.median),
                    })}
                  </p>
                )}
              {lead.p90 === null
                ? null
                : (
                  <p className="m-0 text-sm text-foreground">
                    {translate("delivery.time.p90", { time: words(lead.p90) })}
                  </p>
                )}
            </div>
          )}
        <p className="m-0 text-sm text-foreground/70">{sentence}</p>
        {tooFew || parts.length === 0
          ? null
          : (
            <h3 className="m-0 text-sm font-medium text-foreground">
              {translate("delivery.time.bar.heading")}
            </h3>
          )}
        {tooFew || parts.length === 0
          ? null
          : (
            <p className="m-0 text-sm text-foreground/70">
              {translate("delivery.time.measure", { count: lead.count })}
              {lead.leftOut > 0
                ? ` ${
                  translate("delivery.time.leftOut", { count: lead.leftOut })
                }`
                : ""}
            </p>
          )}
        {tooFew || parts.length === 0 ? null : (
          <SegmentedBar
            label={translate("delivery.time.bar.label", {
              parts: parts.map((part) => `${part.label} ${part.detail}`).join(
                ", ",
              ),
            })}
            parts={parts}
          />
        )}
        {tooFew || !hasUnaccounted
          ? null
          : (
            <p className="m-0 text-sm text-foreground/70">
              <strong>{translate("delivery.time.unaccounted.name")}</strong>
              {" "}
              {translate("delivery.time.unaccounted.text")}
            </p>
          )}
        {tooFew || lead.blockedKnown
          ? null
          : (
            <p className="m-0 text-sm text-foreground/70">
              <strong>{translate("delivery.time.blockedUnknown.name")}</strong>
              {" "}
              {translate("delivery.time.blockedUnknown.text")}
            </p>
          )}
      </div>
    </Card>
  );
}
function FreshnessNotice(props: DeliveryScreenProps) {
  const { translate, locale, timeZone } = useI18n();
  const freshness = props.freshness;
  const lead = props.repositoryNotFound
    ? <span>{translate("delivery.repository.notFound" as never)}</span>
    : null;
  const withLead = (body: ReactNode) =>
    lead === null ? body : (
      <div className="flex flex-col gap-2">
        {lead}
        {body}
      </div>
    );
  if (freshness === null) {
    return lead === null ? null : <Notice tone="information">{lead}</Notice>;
  }
  const time = (iso: string | null) =>
    iso === null ? null : formatDate(new Date(iso), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  const name = (id: string) =>
    props.repositories.find((r) => r.id === id)?.name ?? id;

  if (freshness.kind === "disconnected") {
    const [first, ...others] = freshness.repositoryIds;
    const since = freshness.since === null ? null : formatDate(
      new Date(freshness.since),
      locale,
      { dateStyle: "medium", timeZone },
    );
    return (
      <Notice
        action={props.canReconnect
          ? (
            <Button asChild variant="outline">
              <a
                href={props.reconnectHref}
                onClick={(event) => {
                  event.preventDefault();
                  props.onNavigate(props.reconnectHref);
                }}
              >
                {translate("delivery.fresh.disconnected.reconnect")}
              </a>
            </Button>
          )
          : (
            <p className="m-0 text-sm text-foreground/70">
              {translate("delivery.fresh.disconnected.askAdmin")}
            </p>
          )}
        tone="warning"
      >
        {withLead(
          <div className="flex flex-col gap-1">
            <strong>
              {translate("delivery.fresh.disconnected.title", {
                repository: name(first ?? ""),
              })}
            </strong>
            <span>
              {since === null
                ? translate("delivery.fresh.disconnected.bodyNoDate")
                : translate("delivery.fresh.disconnected.body", {
                  date: since,
                })}
            </span>
            {others.length > 0
              ? (
                <span>
                  {translate("delivery.fresh.disconnected.more", {
                    count: others.length,
                  })}
                </span>
              )
              : null}
          </div>,
        )}
      </Notice>
    );
  }

  if (freshness.kind === "stale") {
    const when = time(freshness.lastRead);
    return (
      <Notice
        action={
          <Button onClick={props.onRefresh} variant="outline">
            {translate("delivery.fresh.refresh")}
          </Button>
        }
        tone="warning"
      >
        {withLead(
          <span>
            {when === null
              ? translate("delivery.fresh.staleUnknown")
              : translate("delivery.fresh.stale", { time: when })}
          </span>,
        )}
      </Notice>
    );
  }

  const when = time(freshness.asOf);
  if (freshness.kind === "complete") {
    return (
      <Notice tone="neutral">
        {withLead(
          <span>
            {when === null
              ? translate("delivery.fresh.asOfUnknown")
              : translate("delivery.fresh.complete", { time: when })}
          </span>,
        )}
      </Notice>
    );
  }
  return (
    <Notice
      action={
        <Button
          onClick={() => {
            props.onShow("tasks");
            props.onMissingOnly(true);
          }}
          variant="outline"
        >
          {translate("delivery.fresh.missing.action")}
        </Button>
      }
      tone="information"
    >
      {withLead(
        <span>
          {[
            when === null
              ? translate("delivery.fresh.asOfUnknown")
              : translate("delivery.fresh.asOf", { time: when }),
            translate("delivery.fresh.tasks", {
              tasks: freshness.tasksMissing,
            }),
            translate("delivery.fresh.neverZero", {
              count: freshness.tasksMissing,
            }),
          ].filter((part) => part !== null).join(" ")}
        </span>,
      )}
    </Notice>
  );
}
function RecordsSection(
  props: DeliveryScreenProps & {
    readonly figureText: (figure: Figure) => string;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const shown: DeliveryShow = props.show ?? "merged";
  const version = props.records.revision?.split("@")[1] ?? null;
  const chosen = props.show !== null;
  const { records } = props;
  const missing = records.rows.filter((row) => row.missing !== null);
  const rows = props.missingOnly ? missing : records.rows;
  const figure = FIGURES.find((entry) => entry.show === shown);
  const figureValue = figure === undefined ? null : props.figures[figure.show];
  const dayAndTime = (iso: string | null) =>
    iso === null ? "\u2014" : formatDate(new Date(iso), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  const duration = (hours: number | null) => {
    if (hours === null) return "\u2014";
    const words = durationWords(hours);
    return translate(words.key, words.params);
  };
  const repositoryName = (id: string | null) =>
    props.repositories.find((r) => r.id === id)?.name ??
      translate("delivery.figure.unknown");
  const isTask = shown === "tasks";
  const heading =
    chosen && figureValue?.kind === "value" && figure !== undefined
      ? translate(
        isTask
          ? "delivery.records.heading.tasks"
          : "delivery.records.heading.pullRequests",
        { count: figureValue.value, figure: translate(figure.label) },
      )
      : translate("delivery.records.heading");
  const reason = (row: RecordRow) =>
    row.missing === null ? null : translate(row.missing);

  const title = (row: RecordRow) => {
    const text = row.title ??
      (row.kind === "task"
        ? translate("delivery.records.untitledTask")
        : translate("delivery.records.untitled", {
          number: row.providerNumber ?? 0,
        }));
    const href = props.taskHref(row.taskId);
    return (
      <InlineLink
        href={href}
        onClick={(event) => {
          event.preventDefault();
          props.onNavigate(href);
        }}
      >
        {text}
      </InlineLink>
    );
  };
  const cellOrReason = (row: RecordRow, text: string | null) =>
    text !== null ? text : reason(row) ?? translate("delivery.figure.unknown");

  const columns: DataTableColumn<RecordRow>[] = [
    {
      id: "title",
      header: translate("delivery.records.column.title"),
      cell: (row) => (
        <div className="flex flex-col">
          {title(row)}
          {row.kind === "task" && row.missing !== null && row.value === null
            ? <p className="m-0 text-sm text-foreground/70">{reason(row)}</p>
            : null}
        </div>
      ),
    },
    ...(isTask ? [] : [{
      id: "repository",
      header: translate("delivery.records.column.repository"),
      cell: (row: RecordRow) =>
        row.providerNumber === null
          ? repositoryName(row.repositoryId)
          : `${repositoryName(row.repositoryId)} #${row.providerNumber}`,
    }]),
    ...(isTask
      ? [
        {
          id: "requested",
          header: translate("delivery.records.column.requested"),
          cell: (row: RecordRow) => dayAndTime(row.requestedAt),
        },
        {
          id: "delivered",
          header: translate("delivery.records.column.delivered"),
          cell: (row: RecordRow) => (
            <div className="flex flex-col">
              {dayAndTime(row.deliveredAt)}
              {row.deliveryPoint === null
                ? null
                : (
                  <p className="m-0 text-sm text-foreground/70">
                    {translate(`delivery.point.${row.deliveryPoint}` as never)}
                  </p>
                )}
            </div>
          ),
        },
        {
          id: "total",
          header: translate("delivery.records.column.total"),
          align: "end" as const,
          cell: (row: RecordRow) => duration(row.value),
        },
        ...(["agentWorking", "queue", "review", "person"] as const).map((
          part,
        ) => ({
          id: part,
          header: translate(`delivery.time.part.${part}` as never),
          align: "end" as const,
          cell: (row: RecordRow) => duration(row.waitHours[part]),
        })),
        {
          id: "notAccounted",
          header: translate("delivery.records.column.notAccounted"),
          align: "end" as const,
          cell: (row: RecordRow) => duration(row.unaccountedHours),
        },
      ]
      : [
        {
          id: "opened",
          header: translate("delivery.records.column.opened"),
          cell: (row: RecordRow) => dayAndTime(row.openedAt),
        },
        ...(shown === "merged" || shown === "lines"
          ? [
            {
              id: "merged",
              header: translate("delivery.records.column.merged"),
              cell: (row: RecordRow) => dayAndTime(row.mergedAt),
            },
            {
              id: "openToMerge",
              header: translate("delivery.records.column.openToMerge"),
              align: "end" as const,
              cell: (row: RecordRow) => duration(row.openToMergeHours),
            },
            {
              id: "lines",
              header: translate("delivery.records.column.lines"),
              align: "end" as const,
              cell: (row: RecordRow) =>
                row.value === null
                  ? cellOrReason(row, null)
                  : formatNumber(row.value, locale),
            },
          ]
          : shown === "closed"
          ? [{
            id: "closed",
            header: translate("delivery.records.column.closed"),
            cell: (row: RecordRow) => dayAndTime(row.closedAt),
          }]
          : []),
      ]),
  ];

  return (
    <Card className="px-6" data-testid="delivery-records">
      <div className="flex flex-col gap-4">
        <PanelTitle
          id="delivery-records-heading"
          tabIndex={-1}
          action={
            <div className="flex flex-wrap items-center gap-2">
              {chosen
                ? (
                  <Button
                    onClick={() => props.onShow(null)}
                    variant="outline"
                  >
                    {translate("delivery.records.clear")}
                  </Button>
                )
                : null}
              {missing.length === 0 && !props.missingOnly ? null : (
                <Button
                  aria-pressed={props.missingOnly}
                  onClick={() => props.onMissingOnly(!props.missingOnly)}
                  variant="outline"
                >
                  {translate("delivery.records.missingOnly", {
                    count: formatNumber(missing.length, locale),
                  })}
                </Button>
              )}
            </div>
          }
        >
          {heading}
        </PanelTitle>
        {records.status === "loading"
          ? (
            <LoadingArea>
              <Skeleton
                aria-label={translate("delivery.records.loading")}
                className="h-32 w-full"
              />
            </LoadingArea>
          )
          : records.status === "error"
          ? (
            <LoadFailedState
              size="panel"
              action={
                <Button onClick={props.onRetryRecords} variant="outline">
                  {translate("delivery.retry")}
                </Button>
              }
              title={translate("delivery.records.error")}
            />
          )
          : (
            <>
              {phone
                ? (
                  rows.length === 0
                    ? (
                      <p className="m-0 text-sm text-foreground/70">
                        {translate("delivery.records.empty")}
                      </p>
                    )
                    : (
                      <div
                        aria-label={translate("delivery.records.caption")}
                        className="flex flex-col"
                        role="list"
                      >
                        {rows.map((row) => (
                          <div key={row.key} role="listitem">
                            <div className="flex flex-col gap-1 border-b py-3">
                              <div className="text-sm">{title(row)}</div>
                              {columns.slice(1).map((column) =>
                                column.id === "delivered"
                                  ? (
                                    <div
                                      className="flex flex-col"
                                      key={column.id}
                                    >
                                      <p className="m-0 text-xs text-foreground/70">
                                        {column.header}:{" "}
                                        {dayAndTime(row.deliveredAt)}
                                      </p>
                                      {row.deliveryPoint === null
                                        ? null
                                        : (
                                          <p className="m-0 text-xs text-foreground/70">
                                            {translate(
                                              `delivery.point.${row.deliveryPoint}` as never,
                                            )}
                                          </p>
                                        )}
                                    </div>
                                  )
                                  : (
                                    <p
                                      className="m-0 text-xs text-foreground/70"
                                      key={column.id}
                                    >
                                      {column.header}: {column.cell(row)}
                                    </p>
                                  )
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                )
                : (
                  <DataTable<RecordRow>
                    caption={translate("delivery.records.caption")}
                    captionHidden
                    columns={columns}
                    emptyMessage={translate("delivery.records.empty")}
                    getRowKey={(row) => row.key}
                    rows={[...rows]}
                  />
                )}
              {records.hasMore
                ? (
                  <CursorControls
                    labels={{
                      controls: translate("delivery.records.caption"),
                      end: "",
                      loadMore: translate("delivery.records.loadMore"),
                      loading: translate("delivery.records.loading"),
                      next: translate("delivery.records.loadMore"),
                      previous: "",
                      retry: translate("delivery.retry"),
                    }}
                    name="delivery-records"
                    onNext={props.onLoadMore}
                    state={records.loadingMore ? "loading" : "ready"}
                    variant="loadMore"
                  />
                )
                : null}
            </>
          )}
        <p className="m-0 text-sm text-foreground/70">
          {version === null
            ? translate(ruleKey(shown, null), { zone: timeZone })
            : translate(ruleKey(shown, version), { zone: timeZone, version })}
        </p>
      </div>
    </Card>
  );
}
