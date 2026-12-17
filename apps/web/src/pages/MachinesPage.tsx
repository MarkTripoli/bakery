import { type ReactNode, useEffect, useState } from "react";
import type { Translator } from "@bakery/i18n";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { GaugeIcon, SearchIcon, ServerIcon, XIcon } from "lucide-react";
import { Breadcrumbs, SettingsContent } from "@/components/ui/page-header";
import { PageHero } from "@/components/ui/page-hero";
import {
  PageWithRail,
  RailPanel,
  RailStat,
} from "@/components/page-rail/page-rail";
import { useShellViewport } from "../app/responsive.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { NothingHereState } from "@/components/states";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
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

const FILTER_MIN_MACHINES = 10;

type MachineRow = WorkerResponse;

export { formatMachineDate };

function StateError({
  busy = false,
  kind,
  onRetry,
  translate,
}: {
  readonly busy?: boolean;
  readonly kind: "offline" | "error";
  readonly onRetry: () => void;
  readonly translate: Translator;
}) {
  return (
    <LoadFailedState
      scene={kind === "offline" ? "offline" : "server-error"}
      state={busy ? "retrying" : "default"}
      title={translate(`machines.${kind}.title` as never)}
      description={translate(`machines.${kind}.description` as never)}
      action={
        <LoadFailedAction
          busy={busy}
          onClick={busy ? undefined : onRetry}
          data-paged-retry="machines"
        >
          {translate("machines.retry" as never)}
        </LoadFailedAction>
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
  const nextWorkerCursor = workerContinuation.data
    ? workerContinuation.data.nextCursor
    : workers.data?.nextCursor;
  const workerPaging = usePagedFocus("machines", {
    pending: workerContinuation.isFetching || workers.isFetching,
    failed: workerContinuation.isError || workers.isError,
    rowCount: rows.length,
    hasMore: Boolean(nextWorkerCursor),
  });
  const [retryingFirst, setRetryingFirst] = useState<
    "offline" | "error" | null
  >(null);
  const refuses = useAccessRefusal();
  const forbidden = workers.isError && refuses(workers.error);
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
  const phone = useShellViewport() === "phone";
  const capacity = working.length === 0 || workers.isPending ? null : (
    <RailPanel
      phone={phone}
      title={translate("machines.rail.capacity" as never)}
    >
      <ul className="m-0 flex list-none flex-col p-0">
        <RailStat
          icon={<GaugeIcon />}
          label={translate("machines.rail.slots" as never)}
          value={translate("machines.rail.ofTotal" as never, {
            count: working.reduce(
              (sum, row) => sum + row.activeAttemptCount,
              0,
            ),
            total: working.reduce((sum, row) => sum + row.slots, 0),
          })}
        />
        <RailStat
          icon={<ServerIcon />}
          label={translate("machines.rail.online" as never)}
          value={translate("machines.rail.ofTotal" as never, {
            count: working.filter((row) => row.connectivity === "online")
              .length,
            total: working.length,
          })}
        />
      </ul>
    </RailPanel>
  );
  const withRail = (body: ReactNode) =>
    capacity === null
      ? body
      : <PageWithRail rail={capacity}>{body}</PageWithRail>;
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
    <Button
      disabled={connectivity === "offline"}
      onClick={() =>
        void navigate({ to: "/machines/new", search: { finish: undefined } })}
    >
      {translate("machines.add" as never)}
    </Button>
  );
  return (
    <>
      <ShellActiveNavigation id="machines" />
      <ShellSlot name="breadcrumbs">
        <Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[{ label: translate("shell.navigation.machines") }]}
        />
      </ShellSlot>
      <SettingsContent data-testid="machines-page" variant="wide">
        <div data-paged-heading="machines">
          <PageHero
            title={translate("machines.title")}
            lead={lead}
            actions={canAdd && !emptyCardShown ? addMachine : null}
          />
        </div>
        {connectivityKind && !(browserOffline && workers.isPending)
          ? (
            <ArtifactNotice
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
            </ArtifactNotice>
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
            <NothingHereState
              scene="empty-workers"
              title={translate("machines.empty.title")}
              description={
                <>
                  {translate(
                    (isAdmin
                      ? "machines.empty.description"
                      : "machines.empty.adminOnly") as never,
                  )}
                  {isAdmin
                    ? (
                      <span className="mt-4 flex justify-center">
                        {addMachine}
                      </span>
                    )
                    : null}
                </>
              }
            />
          )
          : withRail(
            <div className="flex flex-col gap-4">
              {nextWorkerCursor
                ? (
                  <ArtifactNotice tone="information">
                    {translate(
                      "machines.pagination.truncated.machines" as never,
                      {
                        count: rows.length,
                      },
                    )}
                  </ArtifactNotice>
                )
                : null}
              {rows.length > FILTER_MIN_MACHINES
                ? (
                  <div
                    className="relative flex min-w-0 items-center"
                    data-slot="search-field"
                  >
                    <SearchIcon
                      aria-hidden="true"
                      className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
                    />
                    <Input
                      className="pr-9 pl-8"
                      aria-label={translate("machines.search" as never)}
                      placeholder={translate("machines.search" as never)}
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.currentTarget.value)}
                    />
                    {query.length > 0
                      ? (
                        <Button
                          aria-label={translate(
                            "core.actions.clearSearch" as never,
                          )}
                          className="absolute right-0.5"
                          onClick={() => setQuery("")}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      )
                      : null}
                  </div>
                )
                : null}
              {rows.length > FILTER_MIN_MACHINES
                ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <ToggleGroup
                      aria-label={translate("machines.filter.label" as never)}
                      data-name="machine-filter"
                      role="group"
                      type="single"
                      variant="outline"
                      value={filter}
                      onValueChange={(value) => {
                        if (value === "") return;
                        setFilter(value as MachineFilter);
                      }}
                      className="flex-wrap"
                    >
                      {([
                        "all",
                        "needsAttention",
                        "offline",
                        "paused",
                        "retired",
                      ] as const).map((value) => (
                        <ToggleGroupItem
                          key={value}
                          value={value}
                          className="pointer-coarse:h-11"
                        >
                          {translate(`machines.filter.${value}` as never)}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </div>
                )
                : null}
              {rows.length > 0 && visible.length === 0
                ? (
                  <NothingHereState
                    size="panel"
                    title={translate("machines.filter.empty" as never)}
                    action={{
                      label: translate("machines.filter.clear" as never),
                      onClick: () => {
                        setFilter("all");
                        setQuery("");
                      },
                    }}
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
                  <ArtifactNotice tone="error">
                    {translate("machines.pagination.error.machines" as never)}
                  </ArtifactNotice>
                )
                : null}
              {nextWorkerCursor
                ? (
                  <Button
                    variant="outline"
                    className="self-start"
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
                  </Button>
                )
                : null}
            </div>,
          )}
      </SettingsContent>
    </>
  );
}
