import { useState } from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { FormField } from "@/components/form-field";
import { HelpTip } from "@/components/help-tip";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  type DataTableColumn,
  StackedRow,
} from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDate } from "@bakery/i18n";
import type { UsageSummary } from "../api/client.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { AdministratorsOnly } from "./AdministratorsOnly.tsx";
import { usd } from "./usage/usage-money.ts";
import {
  billingKey,
  confirmedFigure,
  moneyOrDash,
  providerName,
  type ProviderRow,
  providerRows,
  recordKey,
} from "./usage/usage-display.ts";
import {
  isUsagePeriod,
  USAGE_PERIODS,
  type UsagePeriod,
} from "./usage/usage-window.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { SegmentedChoice } from "./settings-kit/choices.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { StatTile } from "./settings-kit/stat-tile.tsx";

export type InstallationUsageScreenProps = {
  readonly summary: UsageSummary | null;
  readonly state: "loading" | "error" | "ready" | "empty" | "notFound";
  readonly period: UsagePeriod;
  readonly provider: string | null;
  readonly providers: readonly string[];
  readonly periodError: "incomplete" | "reversed" | "tooLong" | null;
  readonly customFrom: string;
  readonly customTo: string;
  readonly onCustomChange: (
    range: Readonly<{ from: string; to: string }>,
  ) => void;
  readonly onPeriodChange: (period: UsagePeriod) => void;
  readonly onProviderChange: (provider: string | null) => void;
  readonly onRetry: () => void;
  readonly onShowLast30Days: () => void;
  readonly offline: boolean;
  readonly lastUpdated: string | null;
};

export function InstallationUsageScreen(
  {
    summary,
    state,
    period,
    provider,
    providers,
    periodError,
    customFrom,
    customTo,
    onCustomChange,
    onPeriodChange,
    onProviderChange,
    onRetry,
    onShowLast30Days,
    offline,
    lastUpdated,
  }: InstallationUsageScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const money = useMoney();
  const phone = useShellViewport() === "phone";
  const [providerOpen, setProviderOpen] = useState(false);
  const records = (count: number) =>
    translate(recordKey(count), { count: String(count) });

  if (state === "notFound") {
    return (
      <AdministratorsOnly
        body="installation.usage.notFound.body"
        page="installation-usage"
        title="installation.usage.notFound.title"
      />
    );
  }

  const completeness = summary?.completeness ?? "complete";
  const rows = summary?.byProvider ?? [];
  const budgets = summary?.budgetAccounts ?? [];
  const confirmed = confirmedFigure(summary);

  const periodWord = translate("installation.usage.period");
  const providerWord = translate("installation.usage.provider");
  const providerLabel = `${providerWord}: ${
    provider === null
      ? translate("installation.usage.provider.all")
      : providerName(provider)
  }`;
  const providerItems = [
    {
      id: "all",
      label: translate("installation.usage.provider.all"),
      selected: provider === null,
    },
    ...(provider === null || providers.includes(provider)
      ? providers
      : [provider, ...providers]).map((name) => ({
        id: name,
        label: providerName(name),
        selected: name === provider,
      })),
  ];
  const customRow = period === "custom"
    ? (
      <div className="flex min-w-0 flex-col gap-2">
        <div
          className={cn(
            "flex min-w-0 gap-3",
            phone ? "flex-col" : "flex-row flex-wrap",
          )}
        >
          <FormField
            htmlFor="usage-from"
            label={translate("installation.usage.period.from")}
          >
            <Input
              autoComplete="off"
              id="usage-from"
              name="from"
              onChange={(event) =>
                onCustomChange({ from: event.target.value, to: customTo })}
              type="date"
              value={customFrom}
            />
          </FormField>
          <FormField
            htmlFor="usage-to"
            label={translate("installation.usage.period.to")}
          >
            <Input
              autoComplete="off"
              id="usage-to"
              name="to"
              onChange={(event) =>
                onCustomChange({ from: customFrom, to: event.target.value })}
              type="date"
              value={customTo}
            />
          </FormField>
        </div>
        {periodError === "tooLong" || periodError === "reversed"
          ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {translate(
                periodError === "tooLong"
                  ? "installation.usage.period.tooLong"
                  : "installation.usage.period.reversed",
              )}
            </p>
          )
          : null}
      </div>
    )
    : null;
  const filters = (
    <div className="flex flex-wrap items-center gap-2 md:shrink-0 md:flex-nowrap">
      <SegmentedChoice
        label={periodWord}
        onValueChange={(value) => {
          if (isUsagePeriod(value)) onPeriodChange(value);
        }}
        options={USAGE_PERIODS.map((choice) => ({
          label: translate(PERIOD_MESSAGES[choice]),
          value: choice,
        }))}
        value={period}
      />
      <Popover onOpenChange={setProviderOpen} open={providerOpen}>
        <PopoverTrigger asChild>
          <Button aria-label={providerLabel} type="button" variant="outline">
            {providerLabel}
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label={providerWord}
          className="flex w-56 max-w-[calc(100vw-2rem)] flex-col gap-0.5 p-1"
        >
          {providerItems.map((item) => (
            <Button
              aria-pressed={item.selected}
              className="justify-between"
              key={item.id}
              onClick={() => {
                onProviderChange(item.id === "all" ? null : item.id);
                setProviderOpen(false);
              }}
              type="button"
              variant="ghost"
            >
              {item.label}
              {item.selected ? <CheckIcon aria-hidden="true" /> : null}
            </Button>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );

  const notice = completeness === "partial" && summary
    ? (
      <Notice
        title={translate("installation.usage.partial.title")}
        tone="warning"
      >
        {translate(
          summary.unverifiedCount > 0 && summary.unknownCount > 0
            ? "installation.usage.partial.body"
            : summary.unverifiedCount > 0
            ? "installation.usage.partial.unverifiedOnly"
            : "installation.usage.partial.unknownOnly",
          {
            unverified: summary.unverifiedCount,
            unknown: summary.unknownCount,
          },
        )}
      </Notice>
    )
    : completeness === "unknown"
    ? (
      <Notice
        title={translate("installation.usage.unknown.title")}
        tone="information"
      >
        {translate("installation.usage.unknown.body")}
      </Notice>
    )
    : null;
  const emptyDescription = translate("installation.usage.empty.body", {
    from: summary
      ? formatDate(new Date(summary.from), locale, {
        dateStyle: "medium",
        timeZone,
      })
      : "",
    to: summary
      ? formatDate(new Date(summary.to), locale, {
        dateStyle: "medium",
        timeZone,
      })
      : "",
  });

  return (
    <PageFrame data-page="installation-usage" wide>
      <PageTitle
        actions={filters}
        className="md:*:data-[slot=page-title-actions]:shrink-0"
        subtitle={translate("installation.usage.description")}
        title={translate("installation.usage.title")}
      />
      {customRow}
      {state === "ready" ? notice : null}
      {state === "empty"
        ? (
          <Panel>
            <SettingsEmpty
              action={period === "last30" ? undefined : (
                <Button
                  onClick={onShowLast30Days}
                  type="button"
                  variant="outline"
                >
                  {translate("installation.usage.empty.action")}
                </Button>
              )}
              description={emptyDescription}
              title={translate("installation.usage.empty.title")}
            />
          </Panel>
        )
        : null}
      {state === "error"
        ? (
          <Panel>
            <LoadFailed
              action={
                <Button onClick={onRetry} type="button" variant="outline">
                  {translate("installation.usage.retry")}
                </Button>
              }
              title={translate("installation.usage.error")}
            />
          </Panel>
        )
        : null}
      {state === "loading"
        ? (
          <LoadingArea page>
            <div
              aria-label={translate("installation.usage.loading")}
              className="flex flex-col gap-4"
              role="status"
            >
              <div className="grid gap-4 md:grid-cols-3">
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
              </div>
              <Panel>
                <SkeletonRows rows={4} />
              </Panel>
            </div>
          </LoadingArea>
        )
        : null}
      {state === "ready"
        ? (
          <>
            {offline && lastUpdated !== null
              ? (
                <p className="m-0 text-sm text-muted-foreground">
                  {translate("installation.usage.lastUpdated", {
                    time: lastUpdated,
                  })}
                </p>
              )
              : null}
            <div className="grid gap-4 md:grid-cols-3">
              <StatTile
                detail={confirmed.noReceipts
                  ? translate("installation.usage.confirmed.noReceipts")
                  : translate("installation.usage.confirmed.detail")}
                help={{
                  text: translate("installation.usage.confirmed.help"),
                  label: translate("installation.usage.confirmed.label"),
                }}
                aria-label={translate("installation.usage.confirmed.label")}
                label={translate("installation.usage.confirmed.label")}
                value={
                  <span className="text-2xl tracking-tight">
                    {confirmed.noReceipts || summary === null
                      ? "\u2014"
                      : money(confirmed.value)}
                  </span>
                }
              />
              <StatTile
                detail={translate("installation.usage.unverified.detail", {
                  records: records(summary?.unverifiedCount ?? 0),
                })}
                help={{
                  text: translate("installation.usage.unverified.help"),
                  label: translate("installation.usage.unverified.label"),
                }}
                aria-label={translate("installation.usage.unverified.label")}
                label={translate("installation.usage.unverified.label")}
                value={
                  <span className="text-2xl tracking-tight">
                    {summary ? money(summary.unverifiedCostUsd) : "\u2014"}
                  </span>
                }
              />
              <StatTile
                detail={translate("installation.usage.unknownCount.detail")}
                help={{
                  text: translate("installation.usage.unknownCount.help"),
                  label: translate("installation.usage.unknownCount.label"),
                }}
                aria-label={translate("installation.usage.unknownCount.label")}
                label={translate("installation.usage.unknownCount.label")}
                value={
                  <span className="text-2xl tracking-tight">
                    {summary ? records(summary.unknownCount) : "\u2014"}
                  </span>
                }
              />
            </div>
            <Panel title={translate("installation.usage.byProvider.heading")}>
              <UsageProviderTable rows={providerRows(rows)} />
            </Panel>
            {budgets.length > 0
              ? (
                <Panel title={translate("installation.usage.budgets.heading")}>
                  {provider === null
                    ? null
                    : (
                      <p className="m-0 text-xs text-muted-foreground">
                        {translate("installation.usage.budgets.allProviders", {
                          provider: providerName(provider),
                        })}
                      </p>
                    )}
                  <UsageBudgetTable accounts={budgets} />
                </Panel>
              )
              : null}
          </>
        )
        : null}
    </PageFrame>
  );
}

function useMoney(): (amount: string) => string {
  const { translate, locale } = useI18n();
  return (amount) =>
    usd(
      amount,
      (smallest) =>
        translate("installation.usage.lessThanCent", { amount: smallest }),
      locale,
    );
}

function UsageProviderTable({ rows }: { readonly rows: ProviderRow[] }) {
  const { translate } = useI18n();
  const money = useMoney();
  const routeWord = (route: string) => {
    const key = billingKey(route);
    return key === null ? route : translate(key);
  };
  const records = (count: number) =>
    translate(recordKey(count), { count: String(count) });
  const phone = useShellViewport() === "phone";
  const columns: DataTableColumn<ProviderRow>[] = [
    {
      id: "provider",
      rowHeader: true,
      header: translate("installation.usage.byProvider.provider"),
      cell: (row) => (
        <span className="flex flex-col">
          <span>
            {row.key === "total"
              ? translate("installation.usage.byProvider.total")
              : providerName(row.provider)}
          </span>
          {row.model === null
            ? null
            : (
              <span className="text-xs text-muted-foreground">{row.model}</span>
            )}
          {row.key === "total" || row.billingType === ""
            ? null
            : (
              <span className="text-xs text-muted-foreground">
                {routeWord(row.billingType)}
              </span>
            )}
        </span>
      ),
    },
    {
      id: "confirmed",
      header: translate("installation.usage.byProvider.confirmed"),
      align: "end",
      cell: (row) => {
        if (row.subscription) {
          return translate("installation.usage.subscriptionIncluded");
        }
        const figure = moneyOrDash(row.knownCostUsd);
        return figure === null ? "\u2014" : money(figure);
      },
    },
    {
      id: "unverified",
      header: translate("installation.usage.byProvider.unverified"),
      align: "end",
      cell: (row) => row.subscription ? "\u2014" : money(row.unverifiedCostUsd),
    },
    {
      id: "unknown",
      header: translate("installation.usage.byProvider.unknown"),
      align: "end",
      cell: (row) =>
        row.unknownCount === 0
          ? translate("installation.usage.none")
          : records(row.unknownCount),
    },
  ];
  if (phone) {
    return (
      <StackedRecords
        caption={translate("installation.usage.byProvider.caption")}
        columns={columns}
        getRowKey={(row) => row.key}
        rows={rows}
      />
    );
  }
  return (
    <DataTable<ProviderRow>
      caption={translate("installation.usage.byProvider.caption")}
      captionHidden
      columns={columns}
      getRowAttributes={(row) =>
        row.key === "total"
          ? { "data-total": "true" }
          : ({} as Record<`data-${string}`, string>)}
      getRowKey={(row) => row.key}
      rows={rows}
    />
  );
}

function UsageBudgetTable(
  { accounts }: { readonly accounts: UsageSummary["budgetAccounts"] },
) {
  const { translate } = useI18n();
  const money = useMoney();
  const phone = useShellViewport() === "phone";
  const columns: DataTableColumn<BudgetRow>[] = [
    {
      id: "budget",
      header: translate("installation.usage.budgets.budget"),
      cell: (row) =>
        translate(
          row.scopeLabel === "run"
            ? "installation.usage.budgets.scope.run"
            : "installation.usage.budgets.scope.installation",
        ),
    },
    {
      id: "limit",
      header: translate("installation.usage.budgets.limit"),
      align: "end",
      cell: (row) => money(row.limitUsd),
    },
    {
      id: "used",
      header: translate("installation.usage.budgets.used"),
      align: "end",
      cell: (row) => money(row.settledUsd),
    },
    {
      id: "reserved",
      header: (
        <span className="inline-flex items-center gap-1">
          <span>{translate("installation.usage.budgets.reserved")}</span>
          <HelpTip label={translate("installation.usage.budgets.reserved")}>
            {translate("installation.usage.budgets.reservedHelp")}
          </HelpTip>
        </span>
      ),
      align: "end",
      cell: (row) => money(row.reservedUsd),
    },
  ];
  const rows = budgetRows(accounts);
  if (phone) {
    return (
      <StackedRecords
        caption={translate("installation.usage.budgets.caption")}
        columns={columns}
        getRowKey={(row) => row.key}
        labels={{ reserved: translate("installation.usage.budgets.reserved") }}
        rows={rows}
      />
    );
  }
  return (
    <DataTable<BudgetRow>
      caption={translate("installation.usage.budgets.caption")}
      captionHidden
      columns={columns}
      getRowKey={(row) => row.key}
      rows={rows}
    />
  );
}

function StackedRecords<Row>(
  { caption, columns, getRowKey, labels = {}, rows }: {
    readonly caption: string;
    readonly columns: readonly DataTableColumn<Row>[];
    readonly getRowKey: (row: Row) => string;

    readonly labels?: Readonly<Record<string, string>>;
    readonly rows: readonly Row[];
  },
) {
  return (
    <div aria-label={caption} className="flex flex-col" role="list">
      {rows.map((row) => (
        <div key={getRowKey(row)} role="listitem">
          <StackedRow flush title={columns[0].cell(row)}>
            {columns.slice(1).map((column) => (
              <span className="text-xs text-muted-foreground" key={column.id}>
                {labels[column.id] ??
                  (typeof column.header === "string"
                    ? column.header
                    : column.id)}: {column.cell(row)}
              </span>
            ))}
          </StackedRow>
        </div>
      ))}
    </div>
  );
}

export function budgetRows(
  accounts: UsageSummary["budgetAccounts"],
): BudgetRow[] {
  return accounts.map((account) => ({
    key: `${account.scope}:${account.runId ?? ""}:${account.periodStart}`,
    scopeLabel: account.runId === null ? account.scope : "run",
    limitUsd: account.limitUsd,
    settledUsd: account.settledUsd,
    reservedUsd: account.reservedUsd,
  }));
}

export type BudgetRow = {
  readonly key: string;
  readonly scopeLabel: string;
  readonly limitUsd: string;
  readonly settledUsd: string;
  readonly reservedUsd: string;
};

const PERIOD_MESSAGES = {
  last7: "installation.usage.period.last7",
  last30: "installation.usage.period.last30",
  thisMonth: "installation.usage.period.thisMonth",
  custom: "installation.usage.period.custom",
} as const;
