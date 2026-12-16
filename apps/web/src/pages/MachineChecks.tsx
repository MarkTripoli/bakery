import { useEffect } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { DataTable, StackedRow } from "@/components/ui/data-table";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { HelpTip } from "@/components/help-tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { MachineLoading } from "./MachineLoading.tsx";
import { MachinePanel } from "./MachinePanel.tsx";
import { MachineCheckTable } from "./MachineCheckTable.tsx";
import { checkRows, type ReportedCheck } from "./machine-checks.ts";
import { type SoftwareRow, softwareRows } from "./machine-software.ts";
import type { SoftwareChange } from "./machine-software-change.ts";
import {
  SoftwareConfirm,
  softwareName,
  SoftwareOperationCard,
} from "./MachineSoftwareChange.tsx";

function message(
  translate: Translator,
  key: string,
  arguments_?: MessageArguments,
): string {
  return translate(key as MessageKey, arguments_);
}

type Refetchable = {
  readonly isPending?: boolean;
  readonly isError: boolean;
  readonly refetch: () => unknown;
};

export type MachineChecksProps = {
  readonly blockers: Refetchable & {
    readonly data?: {
      readonly failedChecks: readonly Readonly<{
        checkId: string;
        reason?: string | null;
      }>[];
    };
  };
  readonly components: Refetchable & { readonly isSuccess: boolean };
  readonly noCodingAgent: boolean;
  readonly reported: readonly ReportedCheck[];
  readonly reachable: boolean;
  readonly formatDate: (value: string) => string;
  readonly componentItems: Parameters<typeof softwareRows>[0];
  readonly nextComponentCursor: string | null | undefined;
  readonly componentContinuation: Refetchable & {
    readonly isFetching: boolean;
  };
  readonly onLoadMore: (cursor: string) => void;
  readonly isRetired: boolean;
  readonly focusChecks: boolean;
  readonly change: SoftwareChange;
  readonly machine: string;
  readonly isAdmin: boolean;
  readonly offline: boolean;
};

export function MachineChecks(
  {
    blockers,
    noCodingAgent,
    reported,
    reachable,
    formatDate,
    components,
    componentItems,
    nextComponentCursor,
    componentContinuation,
    onLoadMore,
    isRetired,
    focusChecks,
    change,
    machine,
    isAdmin,
    offline,
  }: MachineChecksProps,
) {
  const { translate } = useI18n();
  useEffect(() => {
    if (!focusChecks) return;
    const heading = document.querySelector<HTMLElement>(
      '[data-testid="machine-checks"] h2',
    );
    if (heading === null) return;
    heading.setAttribute("tabindex", "-1");
    heading.setAttribute("data-landing-focus", "true");
    heading.scrollIntoView({ block: "start" });
    heading.focus({ preventScroll: true });
  }, [focusChecks, isRetired]);
  const rows = softwareRows(componentItems);
  return (
    <div className="flex flex-col gap-6">
      {!isRetired
        ? (
          <MachinePanel
            title={message(
              translate,
              "machines.checks.title",
            )}
            testId="machine-checks"
          >
            {blockers.isPending
              ? (
                <MachineLoading
                  label={message(translate, "machines.loading")}
                />
              )
              : blockers.isError
              ? (
                <LoadFailedState
                  size="panel"
                  title={message(
                    translate,
                    "machines.error.title",
                  )}
                  description={message(
                    translate,
                    "machines.error.description",
                  )}
                  action={
                    <LoadFailedAction onClick={() => void blockers.refetch()}>
                      {message(translate, "machines.retry")}
                    </LoadFailedAction>
                  }
                />
              )
              : (
                <MachineCheckTable
                  noCodingAgent={noCodingAgent}
                  rows={checkRows(reported, blockers.data?.failedChecks ?? [])}
                  reachable={reachable}
                  formatDate={formatDate}
                />
              )}
          </MachinePanel>
        )
        : null}
      <SoftwareSection
        components={components}
        componentContinuation={componentContinuation}
        nextComponentCursor={nextComponentCursor}
        onLoadMore={onLoadMore}
        rows={rows}
        change={change}
        machine={machine}
        isAdmin={isAdmin}
        offline={offline}
        isRetired={isRetired}
        formatDate={formatDate}
      />
    </div>
  );
}

function SoftwareSection(
  {
    components,
    componentContinuation,
    nextComponentCursor,
    onLoadMore,
    rows,
    change,
    machine,
    isAdmin,
    offline,
    isRetired,
    formatDate,
  }: {
    readonly components: MachineChecksProps["components"];
    readonly componentContinuation: MachineChecksProps["componentContinuation"];
    readonly nextComponentCursor: string | null | undefined;
    readonly onLoadMore: (cursor: string) => void;
    readonly rows: readonly SoftwareRow[];
    readonly change: SoftwareChange;
    readonly machine: string;
    readonly isAdmin: boolean;
    readonly offline: boolean;
    readonly isRetired: boolean;
    readonly formatDate: (value: string) => string;
  },
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const updateText = (row: SoftwareRow) =>
    row.installedBy === "external"
      ? message(translate, "machines.software.update.external")
      : row.update.kind === "available"
      ? message(translate, "machines.software.update.available", {
        version: row.update.version,
      })
      : message(
        translate,
        row.update.kind === "upToDate"
          ? "machines.software.update.upToDate"
          : "machines.software.update.notReported",
      );
  const updateAction = (row: SoftwareRow) => {
    const update = row.update;
    if (
      !isAdmin || isRetired || row.installedBy !== "bakery" ||
      update.kind !== "available"
    ) return null;
    return (
      <Button
        variant="outline"
        aria-label={message(translate, "machines.software.updateLabel", {
          name: softwareName(translate, row.name),
          version: update.version,
        })}
        onClick={() => change.ask({ name: row.name, version: update.version })}
      >
        {message(translate, "machines.software.updateButton", {
          version: update.version,
        })}
      </Button>
    );
  };
  const updateCell = (row: SoftwareRow) => {
    const action = updateAction(row);
    return (
      <div className="flex flex-col gap-2">
        <p className="flex items-start gap-1 text-sm" data-hung-tip>
          {updateText(row)}
          {row.installedBy === "external"
            ? (
              <HelpTip label={updateText(row)}>
                {message(translate, "machines.software.update.externalHelp")}
              </HelpTip>
            )
            : null}
        </p>
        {action === null
          ? null
          : <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
    );
  };
  return (
    <MachinePanel
      title={message(translate, "machines.software.title")}
      testId="machine-software"
    >
      {change.readFailed
        ? (
          <ArtifactNotice
            tone="error"
            action={
              <Button
                aria-busy={change.readRetrying || undefined}
                disabled={change.readRetrying}
                onClick={change.retryRead}
                type="button"
                variant="ghost"
              >
                {change.readRetrying
                  ? (
                    <LoaderCircleIcon
                      aria-hidden="true"
                      className="animate-spin"
                    />
                  )
                  : null}
                {message(translate, "machines.retry")}
              </Button>
            }
          >
            {message(translate, "machines.software.readFailed")}
          </ArtifactNotice>
        )
        : null}
      <SoftwareOperationCard
        change={change}
        machine={machine}
        oldVersion={rows.find((row) => row.name === change.card?.name)
          ?.version ?? null}
        isAdmin={isAdmin}
        formatDate={formatDate}
      />
      <p className="text-sm text-foreground/70">
        {message(translate, "machines.software.intro")}
      </p>
      {nextComponentCursor
        ? (
          <ArtifactNotice tone="information">
            {message(translate, "machines.pagination.truncated.components", {
              count: rows.length,
            })}
          </ArtifactNotice>
        )
        : null}
      {components.isError
        ? (
          <LoadFailedState
            size="panel"
            title={message(translate, "machines.error.title")}
            description={message(translate, "machines.error.description")}
            action={
              <LoadFailedAction onClick={() => void components.refetch()}>
                {message(translate, "machines.retry")}
              </LoadFailedAction>
            }
          />
        )
        : rows.length > 0 && phone
        ? (
          <div
            className="flex flex-col"
            role="list"
            aria-label={message(translate, "machines.software.title")}
          >
            {rows.map((row) => (
              <div key={row.key} role="listitem">
                <StackedRow
                  title={row.agent
                    ? message(translate, `machines.agent.${row.agent}`)
                    : row.name}
                  status={
                    <Badge
                      data-tone={row.update.kind === "available"
                        ? "warning"
                        : "neutral"}
                      variant={row.update.kind === "available"
                        ? "outline"
                        : "secondary"}
                      className={row.update.kind === "available"
                        ? "border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100"
                        : undefined}
                    >
                      {updateText(row)}
                    </Badge>
                  }
                >
                  {updateAction(row)}
                  <p className="text-xs text-foreground/70">
                    {message(translate, "machines.software.line", {
                      kind: message(
                        translate,
                        `machines.software.kind.${row.kind}`,
                      ),
                      version: row.version,
                      owner: message(
                        translate,
                        `machines.software.owner.${row.installedBy}`,
                      ),
                    })}
                  </p>
                </StackedRow>
              </div>
            ))}
          </div>
        )
        : rows.length > 0
        ? (
          <DataTable
            caption={message(translate, "machines.software.title")}
            captionHidden
            columns={[
              {
                id: "name",
                header: message(translate, "machines.software.col.name"),
                cell: (row: SoftwareRow) =>
                  row.agent
                    ? message(translate, `machines.agent.${row.agent}`)
                    : row.name,
              },
              {
                id: "kind",
                header: message(translate, "machines.software.col.kind"),
                cell: (row: SoftwareRow) =>
                  message(translate, `machines.software.kind.${row.kind}`),
              },
              {
                id: "version",
                header: message(translate, "machines.software.col.version"),
                cell: (row: SoftwareRow) => row.version,
              },
              {
                id: "installedBy",
                header: message(translate, "machines.software.col.installedBy"),
                cell: (row: SoftwareRow) =>
                  message(
                    translate,
                    `machines.software.owner.${row.installedBy}`,
                  ),
              },
              {
                id: "update",
                header: message(translate, "machines.software.col.update"),
                cell: updateCell,
              },
            ]}
            emptyMessage={message(translate, "machines.software.empty")}
            getRowKey={(row) => row.key}
            rows={[...rows]}
          />
        )
        : components.isSuccess
        ? (
          <p className="text-sm">
            {message(translate, "machines.software.empty")}
          </p>
        )
        : <MachineLoading label={message(translate, "machines.loading")} />}
      {change.notice === null
        ? null
        : (
          <p className="text-sm text-destructive" role="alert">
            {message(
              translate,
              change.notice === "inProgress"
                ? "machines.software.notice.inProgress"
                : change.notice === "readFailed"
                ? "machines.software.notice.readFailed"
                : "machines.software.notice.failed",
            )}
          </p>
        )}
      <SoftwareConfirm change={change} machine={machine} offline={offline} />
      {componentContinuation.isError
        ? (
          <ArtifactNotice tone="error">
            {message(translate, "machines.pagination.error.components")}
          </ArtifactNotice>
        )
        : null}
      {nextComponentCursor
        ? (
          <Button
            variant="outline"
            disabled={componentContinuation.isFetching}
            onClick={() =>
              componentContinuation.isError
                ? void componentContinuation.refetch()
                : onLoadMore(nextComponentCursor)}
          >
            {componentContinuation.isFetching
              ? message(translate, "machines.pagination.loadingMore")
              : message(translate, "machines.pagination.loadMore")}
          </Button>
        )
        : null}
    </MachinePanel>
  );
}
