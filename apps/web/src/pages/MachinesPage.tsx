import { useEffect, useState } from "react";
import type { Translator } from "@bakery/i18n";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { WorkerResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  workerComponentsListQueryOptions,
  workersListQueryOptions,
} from "../api/query.ts";
import {
  asyncKindForConnectivity,
  asyncKindForError,
} from "../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { useConnectivity } from "../app/connectivity.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { usePagedFocus } from "../app/focus.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { settingsCrumb } from "../shell/settings-crumb.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { FinishingSetup } from "./FinishingSetup.tsx";
import { type FoundAgents, MachineList } from "./MachineList.tsx";
import { foundAgents } from "./machine-found-agents.ts";
import {
  formatMachineDate,
  machineBadge,
  type MachineFilter,
  machineMatchesFilter,
} from "./machine-state.ts";
import { useOffline } from "../shell/offline-read.tsx";

// Above this many machines the list offers a filter; below it, it is just a list.
const FILTER_MIN_MACHINES = 10;

type MachineRow = WorkerResponse;

export { formatMachineDate };

function StateError({
  busy = false,
  kind,
  onRetry,
  translate,
}: {
  /** A retry is in flight: the button stays where it is, busy, so focus never leaves it. */
  readonly busy?: boolean;
  readonly kind: "offline" | "error";
  readonly onRetry: () => void;
  readonly translate: Translator;
}) {
  return (
    <UI.ErrorState
      data-span="column"
      scene={kind === "offline" ? "offline" : "server-error"}
      state={busy ? "retrying" : "default"}
      title={translate(`machines.${kind}.title` as never)}
      description={translate(`machines.${kind}.description` as never)}
      action={
        <UI.Button
          aria-busy={busy || undefined}
          variant="secondary"
          onClick={busy ? undefined : onRetry}
          // The paged-focus rule's retry target: a retried first read that
          // fails again puts focus back on this button.
          data-paged-retry="machines"
        >
          {translate("machines.retry" as never)}
        </UI.Button>
      }
    />
  );
}

export function MachinesPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const [workerCursor, setWorkerCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState<MachineFilter>("all");
  const [query, setQuery] = useState("");
  const workers = useQuery(
    workersListQueryOptions(api, scope, { limit: 100 }),
  );
  const workerContinuationOptions = workersListQueryOptions(api, scope, {
    cursor: workerCursor ?? undefined,
    limit: 100,
  });
  const workerContinuation = useQuery({
    ...workerContinuationOptions,
    queryKey: [...workerContinuationOptions.queryKey, "continuation"] as const,
    enabled: Boolean(scope.organizationId && workerCursor),
  });
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const browserOffline = useOffline();
  const connectivity = useConnectivity({
    refetch: workers.refetch,
    refetching: workers.isFetching || workerContinuation.isFetching,
    dataUpdatedAt: workers.dataUpdatedAt,
  });
  useEffect(() => {
    setWorkerCursor(null);
  }, [scope.organizationId]);
  const organizationId = scope.organizationId;
  const rows = [
    ...(workers.data?.items ?? []),
    ...(workerContinuation.data?.items ?? []),
  ];
  const needle = query.trim().toLowerCase();
  const visible = rows.filter((row) =>
    machineMatchesFilter(row, filter) &&
    (needle === "" || row.name.toLowerCase().includes(needle))
  );
  // As above: the continuation's null cursor ends the list.
  const nextWorkerCursor = workerContinuation.data
    ? workerContinuation.data.nextCursor
    : workers.data?.nextCursor;
  const workerPaging = usePagedFocus("machines", {
    pending: workerContinuation.isFetching || workers.isFetching,
    failed: workerContinuation.isError || workers.isError,
    rowCount: rows.length,
    hasMore: Boolean(nextWorkerCursor),
  });
  // A retried first read: the failure stays on screen, with its Retry button
  // busy, until the answer arrives. Without it the button would be replaced by
  // the loading state and focus would fall to the page body for the wait.
  const [retryingFirst, setRetryingFirst] = useState<
    "offline" | "error" | null
  >(null);
  const refuses = useAccessRefusal();
  const forbidden = workers.isError && refuses(workers.error);
  // The add action is for an administrator who can read the list at all.
  const canAdd = isAdmin && !forbidden;
  const emptyCardShown = !forbidden && !workers.isError &&
    retryingFirst === null && rows.length === 0 && !workers.isPending;
  const connectivityKind = asyncKindForConnectivity(connectivity);
  const working = rows.filter((row) => machineBadge(row) !== "retired");
  const lead = working.length === 0 || workers.isPending
    ? translate("machines.description")
    : translate("machines.lead.counts" as never, {
      online: working.filter((row) => row.connectivity === "online").length,
      total: working.length,
      used: working.reduce((sum, row) => sum + row.activeAttemptCount, 0),
      slots: working.reduce((sum, row) => sum + row.slots, 0),
    });
  const inventoried = visible.filter((row) => machineBadge(row) !== "retired");
  const components = useQueries({
    queries: inventoried.map((row) =>
      workerComponentsListQueryOptions(api, scope, row.id)
    ),
  });
  const found: FoundAgents = new Map(
    inventoried.flatMap((row, index) => {
      const read = components[index]?.data;
      return read === undefined ? [] : [[row.id, foundAgents(read.items)]];
    }),
  );
  const openMachine = (row: MachineRow, tab?: "checks") =>
    void navigate(
      tab === "checks"
        ? { to: "/machines/$machineId/checks", params: { machineId: row.id } }
        : { to: "/machines/$machineId", params: { machineId: row.id } },
    );
  const addMachine = (
    <UI.Button
      variant="primary"
      disabled={connectivity === "offline"}
      onClick={() =>
        void navigate({ to: "/machines/new", search: { finish: undefined } })}
    >
      {translate("machines.add" as never)}
    </UI.Button>
  );
  return (
    <>
      <ShellActiveNavigation id="machines" />
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            settingsCrumb(translate("shell.states.settingsTitle")),
            { label: translate("shell.navigation.machines") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="machines-page" variant="wide">
        {/* The wrapper is what the first-read retry looks for; the focus goes to its heading. */}
        <div data-paged-heading="machines">
          <UI.PageHeader
            flush
            heroActions
            variant="list"
            title={translate("machines.title")}
            subtitle={lead}
            actions={canAdd && !emptyCardShown ? addMachine : null}
          />
        </div>
        {connectivityKind && !(browserOffline && workers.isPending)
          ? (
            <UI.AlertBanner
              tone={connectivityKind === "offline" ? "warning" : "information"}
            >
              {connectivityKind === "offline" && workers.data
                ? translate("machines.offline.lastUpdated" as never, {
                  time: formatMachineDate(
                    new Date(workers.dataUpdatedAt).toISOString(),
                    locale,
                    timeZone,
                    "",
                  ),
                })
                : translate(
                  `machines.${connectivityKind}.description` as never,
                )}
            </UI.AlertBanner>
          )
          : null}
        {organizationId && canAdd
          ? (
            <FinishingSetup
              organizationId={organizationId}
              scope={scope}
              api={api}
              translate={translate}
            />
          )
          : null}
        {forbidden
          ? <NoAccess page={translate("machines.title")} />
          : workers.isError || retryingFirst !== null
          ? (
            <StateError
              busy={retryingFirst !== null}
              kind={retryingFirst ?? (asyncKindForError(workers.error) ===
                  "offline"
                ? "offline"
                : "error")}
              onRetry={() => {
                // A failed first read, retried: focus lands on the page heading
                // when it works, back on Retry when it fails again.
                workerPaging.ask("first");
                setRetryingFirst(
                  asyncKindForError(workers.error) === "offline"
                    ? "offline"
                    : "error",
                );
                void workers.refetch().finally(() => setRetryingFirst(null));
              }}
              translate={translate}
            />
          )
          : rows.length === 0 && !workers.isPending
          ? (
            <UI.EmptyState
              scene="empty-workers"
              title={translate("machines.empty.title")}
              description={translate(
                (isAdmin
                  ? "machines.empty.description"
                  : "machines.empty.adminOnly") as never,
              )}
              action={isAdmin ? addMachine : undefined}
              variant="firstUse"
            />
          )
          : (
            <UI.Stack gap="standard">
              {nextWorkerCursor
                ? (
                  <UI.AlertBanner tone="information">
                    {translate(
                      "machines.pagination.truncated.machines" as never,
                      {
                        count: rows.length,
                      },
                    )}
                  </UI.AlertBanner>
                )
                : null}
              {rows.length > FILTER_MIN_MACHINES
                ? (
                  <UI.SearchField
                    aria-label={translate("machines.search" as never)}
                    placeholder={translate("machines.search" as never)}
                    clearLabel={translate("core.actions.clearSearch" as never)}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                )
                : null}
              {rows.length > FILTER_MIN_MACHINES
                ? (
                  <UI.Inline gap="compact">
                    <UI.SegmentedControl
                      aria-label={translate("machines.filter.label" as never)}
                      name="machine-filter"
                      variant="inline"
                      value={filter}
                      onChange={(value) => setFilter(value as MachineFilter)}
                      options={([
                        "all",
                        "needsAttention",
                        "offline",
                        "paused",
                        "retired",
                      ] as const)
                        .map((value) => ({
                          value,
                          label: translate(
                            `machines.filter.${value}` as never,
                          ),
                        }))}
                    />
                  </UI.Inline>
                )
                : null}
              {rows.length > 0 && visible.length === 0
                ? (
                  <UI.EmptyState
                    title={translate("machines.filter.empty" as never)}
                    action={
                      <UI.Button
                        variant="secondary"
                        onClick={() => {
                          setFilter("all");
                          setQuery("");
                        }}
                      >
                        {translate("machines.filter.clear" as never)}
                      </UI.Button>
                    }
                    variant="filtered"
                  />
                )
                : null}
              <div
                data-paged-list="machines"
                hidden={rows.length > 0 && visible.length === 0}
              >
                <MachineList
                  rows={visible}
                  loading={workers.isPending}
                  stale={connectivity !== "online"}
                  found={found}
                  onOpen={openMachine}
                  translate={translate}
                />
              </div>
              {workerContinuation.isError
                ? (
                  <UI.AlertBanner tone="error">
                    {translate("machines.pagination.error.machines" as never)}
                  </UI.AlertBanner>
                )
                : null}
              {nextWorkerCursor
                ? (
                  <UI.Button
                    variant="secondary"
                    data-paged-more="machines"
                    data-paged-retry={workerContinuation.isError
                      ? "machines"
                      : undefined}
                    disabled={workerContinuation.isFetching}
                    onClick={() => {
                      workerPaging.ask("more", workers.data?.items.length);
                      if (workerContinuation.isError) {
                        void workerContinuation.refetch();
                      } else setWorkerCursor(nextWorkerCursor);
                    }}
                  >
                    {workerContinuation.isFetching
                      ? translate("machines.pagination.loadingMore" as never)
                      : workerContinuation.isError
                      ? translate("machines.retry" as never)
                      : translate("machines.pagination.loadMore" as never)}
                  </UI.Button>
                )
                : null}
            </UI.Stack>
          )}
      </UI.SettingsContent>
    </>
  );
}
