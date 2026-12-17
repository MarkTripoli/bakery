import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { SearchIcon, XIcon } from "lucide-react";
import { Combobox } from "@/components/ui/combobox";
import { CellStack, DataTable, StackedRow } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  machineModelsQueryOptions,
  providerRouteHealthQueryOptions,
  providerRoutesListQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { MachinePanel } from "./MachinePanel.tsx";
import type { AgentRow } from "./machine-agents.ts";
import { formatMachineDate } from "./MachinesPage.tsx";
import {
  agentOfHarness,
  filterModels,
  modelMuted,
  modelNote,
  modelsEmpty,
  modelsForMachine,
  modelState,
  modelTone,
  needsFilters,
  needsHealthRead,
  type RouteFacts,
  statusAfterSwitch,
  turnedOffNotice,
  updateRefusal,
} from "./machine-models.ts";
import type { CodingAgent } from "./machine-state.ts";
import { MachineLoading } from "./MachineLoading.tsx";

const MODEL_TONE_CLASS = {
  success: "bg-success/10 text-emerald-800 dark:text-emerald-300",
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100",
  danger: "",
  neutral: "",
} as const;

type Say = (key: string, arguments_?: MessageArguments) => string;

/** What is known of this machine's sign-ins: still being read, could not be read, or read. */
export type MachineBindings =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "failed" }>
  | Readonly<{ state: "ready"; ids: ReadonlySet<string> }>;

/**
 * The machine page's Models tab (#70 slice 4): every model this machine may use, one state each, and
 * for an administrator a switch that turns one on or off. Work is sent only to the models listed here.
 */
export function MachineModels(
  {
    machineId,
    isAdmin,
    offline,
    agents,
    bindings,
    retryBindings,
    justAdded,
    signInHref,
    readOnly = false,
  }: {
    readonly readOnly?: boolean;
    readonly machineId: string;
    readonly isAdmin: boolean;
    readonly offline: boolean;
    readonly agents: readonly AgentRow[];
    /**
     * This machine's own coding-agent sign-ins, which are what tie a model to it. Only an
     * administrator can read them; until they are read no list is drawn, never a guess.
     */
    readonly bindings: MachineBindings;
    /** Reads the sign-ins again after they failed to load. */
    readonly retryBindings: () => void;
    /** True once the page was reached from a saved model, which says so once. */
    readonly justAdded: boolean;
    /** Where the person goes to sign a coding agent in. */
    readonly signInHref: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const say: Say = (key, arguments_) =>
    translate(key as MessageKey, arguments_);
  const phone = useShellViewport() === "phone";
  const list = useQuery({
    ...providerRoutesListQueryOptions(api, scope),
    enabled: isAdmin,
  });
  const own = useQuery({
    ...machineModelsQueryOptions(api, scope, machineId),
    enabled: !isAdmin && Boolean(scope.organizationId),
  });
  const [search, setSearch] = useState("");
  const [agentFilter, setAgentFilter] = useState<CodingAgent | "all">("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [problem, setProblem] = useState<"changed" | "failed" | null>(null);

  const served: readonly RouteFacts[] = list.data?.items ?? [];
  const all: RouteFacts[] = !isAdmin
    ? (own.data?.items ?? []).map((model) => ({
      ...model,
      workerBindingId: null,
      version: 0,
    }))
    : bindings.state === "ready"
    ? modelsForMachine(served, bindings.ids)
    : [];
  // A reason is read only for a model that is in trouble: the others have nothing to say.
  const troubled = all.filter(needsHealthRead);
  const health = useQueries({
    queries: troubled.map((route) =>
      providerRouteHealthQueryOptions(api, scope, route.id)
    ),
  });
  const healthOf = (id: string) => {
    const index = troubled.findIndex((route) => route.id === id);
    const data = index < 0 ? undefined : health[index]?.data;
    return data === undefined
      ? null
      : { reason: data.reason ?? null, reasonSince: data.reasonSince ?? null };
  };

  const filtering = needsFilters(all.length);
  const shown = filtering
    ? filterModels(all, { search, agent: agentFilter })
    : all;
  const empty = isAdmin ? modelsEmpty(agents, all.length) : null;
  const read = isAdmin ? list : own;
  const turnedOff = turnedOffNotice(all);
  const time = (value: string) =>
    formatMachineDate(value, locale, timeZone, say("machines.never"));

  const toggle = async (route: RouteFacts) => {
    if (!scope.organizationId) return;
    setBusyId(route.id);
    setProblem(null);
    const result = await api.providerRoutes.update({
      organizationId: scope.organizationId,
      id: route.id,
      input: { status: statusAfterSwitch(route) },
      version: route.version,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!result.ok) {
      setProblem(
        updateRefusal(
          result.error.kind === "problem" ? result.error.problem : null,
        ),
      );
    }
    // Whether it worked or someone else got there first, the list shown is the latest one.
    await queryClient.invalidateQueries({
      queryKey: [
        "protected",
        scope.sessionGeneration,
        scope.organizationId ?? "none",
        "providerRoutes.list",
      ],
    });
    setBusyId(null);
  };

  const add = () =>
    void navigate({
      to: "/machines/$machineId/models/new",
      params: { machineId },
    });

  const canChange = isAdmin && !readOnly;
  const inPanel = (children: ReactNode) => (
    <MachinePanel title={say("machines.models.title")}>{children}</MachinePanel>
  );
  if (read.isPending || isAdmin && bindings.state === "loading") {
    return inPanel(<MachineLoading label={say("machines.loading")} />);
  }
  if (read.isError || isAdmin && bindings.state === "failed") {
    return inPanel(
      <LoadFailedState
        size="panel"
        title={say("machines.models.loadFailed")}
        action={
          <LoadFailedAction
            onClick={() => {
              void read.refetch();
              if (isAdmin) retryBindings();
            }}
          >
            {say("machines.models.retry")}
          </LoadFailedAction>
        }
      />,
    );
  }

  const stateBadge = (row: RouteFacts) => {
    const state = modelState(row);
    const tone = modelTone(state);
    return (
      <Badge
        data-tone={tone}
        variant={tone === "danger"
          ? "destructive"
          : tone === "neutral"
          ? "secondary"
          : "outline"}
        className={cn(MODEL_TONE_CLASS[tone])}
      >
        {say(`machines.models.state.${state}`)}
      </Badge>
    );
  };
  const inUse = (row: RouteFacts) =>
    row.status === "revoked" ? null : (
      <Switch
        aria-label={say("machines.models.use", { model: row.model })}
        aria-busy={busyId === row.id || undefined}
        checked={row.status === "active"}
        disabled={offline || busyId !== null}
        onCheckedChange={() => void toggle(row)}
      />
    );
  // A model that is not in use is quiet.
  const quiet = (row: RouteFacts, content: ReactNode) =>
    modelMuted(row)
      ? <span className="text-sm text-foreground/70">{content}</span>
      : content;
  const agentName = (row: RouteFacts) => {
    const agent = agentOfHarness(row.harness);
    return agent === null ? row.harness : say(`machines.agent.${agent}`);
  };
  const paymentName = (row: RouteFacts) =>
    say(
      `machines.models.payment.${
        row.billingRoute === "api_metered"
          ? "apiKey"
          : row.billingRoute === "local"
          ? "local"
          : "subscription"
      }`,
    );

  return (
    <MachinePanel
      title={say("machines.models.title")}
      testId="machine-models"
      action={canChange && empty === null
        ? (
          <Button disabled={offline} onClick={add}>
            {say("machines.models.add")}
          </Button>
        )
        : undefined}
    >
      <p className="text-sm">{say("machines.models.intro")}</p>
      {isAdmin ? null : (
        <p className="text-sm text-foreground/70">
          {say("machines.models.adminChangeOnly")}
        </p>
      )}
      {!isAdmin && all.length === 0
        ? <ModelsEmpty title={say("machines.models.empty.title")} />
        : empty === "none"
        ? (
          <ModelsEmpty
            title={say("machines.models.empty.title")}
            description={say("machines.models.empty.body")}
            action={canChange
              ? (
                <Button disabled={offline} onClick={add}>
                  {say("machines.models.add")}
                </Button>
              )
              : undefined}
          />
        )
        : empty === "signInFirst"
        ? (
          <ModelsEmpty
            title={say("machines.models.signInFirst.title")}
            description={say("machines.models.signInFirst.body")}
            action={canChange
              ? (
                <Button onClick={() => void navigate({ href: signInHref })}>
                  {say("machines.models.signInFirst.action")}
                </Button>
              )
              : undefined}
          />
        )
        : (
          <>
            {filtering
              ? (
                <FilterRow phone={phone}>
                  <div
                    className="relative flex min-w-0 flex-1 items-center"
                    data-slot="search-field"
                  >
                    <SearchIcon
                      aria-hidden="true"
                      className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
                    />
                    <Input
                      className="pr-9 pl-8"
                      id="machine-models-search"
                      name="machine-models-search"
                      aria-label={say("machines.models.search")}
                      placeholder={say("machines.models.search")}
                      type="search"
                      value={search}
                      onChange={(event) => setSearch(event.currentTarget.value)}
                    />
                    {search.length > 0
                      ? (
                        <Button
                          aria-label={say("core.actions.clearSearch")}
                          className="absolute right-0.5"
                          onClick={() => setSearch("")}
                          size="icon-sm"
                          type="button"
                          variant="ghost"
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      )
                      : null}
                  </div>
                  <Combobox
                    appearance="filter"
                    label={say("machines.models.filterAgent")}
                    value={agentFilter}
                    onChange={(event) =>
                      setAgentFilter(event.target.value as CodingAgent | "all")}
                    options={[
                      {
                        value: "all",
                        label: say("machines.models.allAgents"),
                      },
                      ...(["claude", "codex", "pi"] as const).map((agent) => ({
                        value: agent,
                        label: say(`machines.agent.${agent}`),
                      })),
                    ]}
                  />
                </FilterRow>
              )
              : null}
            {phone
              ? (
                <div
                  className="flex flex-col"
                  role="list"
                  aria-label={say("machines.models.caption")}
                >
                  {shown.length === 0
                    ? (
                      <p className="text-sm text-foreground/70">
                        {say("machines.models.noMatch")}
                      </p>
                    )
                    : shown.map((row) => {
                      const note = noteLine(
                        row,
                        healthOf(row.id),
                        say,
                        time,
                        isAdmin,
                      );
                      return (
                        <div
                          key={row.id}
                          role="listitem"
                          data-model-id={row.id}
                        >
                          <StackedRow
                            title={quiet(row, row.model)}
                            status={
                              <div className="flex flex-col gap-2">
                                {stateBadge(row)}
                                {canChange
                                  ? (
                                    <div className="flex flex-wrap items-center justify-end gap-2">
                                      {inUse(row)}
                                    </div>
                                  )
                                  : null}
                              </div>
                            }
                          >
                            <p className="text-xs text-foreground/70">
                              {say("machines.models.line", {
                                provider: row.provider,
                                agent: agentName(row),
                                payment: paymentName(row),
                              })}
                            </p>
                            {note
                              ? (
                                <p className="text-xs text-foreground/70">
                                  {note}
                                </p>
                              )
                              : null}
                          </StackedRow>
                        </div>
                      );
                    })}
                </div>
              )
              : (
                <DataTable<RouteFacts>
                  caption={say("machines.models.caption")}
                  captionHidden
                  variant="ruled"
                  inset="edge"
                  rowSize="double"
                  rows={shown}
                  state="ready"
                  emptyMessage={say("machines.models.noMatch")}
                  getRowKey={(row) => row.id}
                  getRowAttributes={(row) => ({
                    "data-model-id": row.id,
                    "data-muted": String(modelMuted(row)),
                  })}
                  columns={[
                    {
                      id: "model",
                      header: say("machines.models.col.model"),
                      cell: (row) => {
                        const note = noteLine(
                          row,
                          healthOf(row.id),
                          say,
                          time,
                          isAdmin,
                        );
                        // A quiet row greys its name too, which the cell's own title cannot do.
                        return modelMuted(row)
                          ? (
                            <div className="flex flex-col">
                              <p className="text-sm text-foreground/70">
                                {row.model}
                              </p>
                              {note
                                ? (
                                  <p className="text-xs text-foreground/70">
                                    {note}
                                  </p>
                                )
                                : null}
                            </div>
                          )
                          : <CellStack title={row.model} detail={note} />;
                      },
                    },
                    {
                      id: "provider",
                      width: "12%",
                      header: say("machines.models.col.provider"),
                      cell: (row) => quiet(row, row.provider),
                    },
                    {
                      id: "agent",
                      width: "13%",
                      header: say("machines.models.col.agent"),
                      cell: (row) => quiet(row, agentName(row)),
                    },
                    {
                      id: "payment",
                      width: "15%",
                      header: say("machines.models.col.payment"),
                      cell: (row) => quiet(row, paymentName(row)),
                    },
                    {
                      id: "state",
                      width: "15%",
                      header: say("machines.models.col.state"),
                      cell: (row) => stateBadge(row),
                    },
                    ...(canChange
                      ? [{
                        id: "inUse",
                        width: "8%",
                        align: "end" as const,
                        header: say("machines.models.col.inUse"),
                        cell: (row: RouteFacts) => inUse(row),
                      }]
                      : []),
                  ]}
                />
              )}
            {turnedOff
              ? (
                <ArtifactNotice tone="information">
                  {say("machines.models.turnedOffNotice", {
                    model: turnedOff.model,
                  })}
                </ArtifactNotice>
              )
              : null}
            {/* "Added." sits under the list with the other notices. */}
            {justAdded
              ? (
                <ArtifactNotice tone="success">
                  {say("machines.models.added")}
                </ArtifactNotice>
              )
              : null}
            {problem === "changed"
              ? (
                <ArtifactNotice tone="warning">
                  {say("machines.models.changed")}
                </ArtifactNotice>
              )
              : problem === "failed"
              ? (
                <ArtifactNotice tone="error">
                  {say("machines.models.switchFailed")}
                </ArtifactNotice>
              )
              : null}
          </>
        )}
    </MachinePanel>
  );
}

/** The search and the filter: one row on a desktop; on a phone each has the whole column, like every field. */
function FilterRow(
  { phone, children }: {
    readonly phone: boolean;
    readonly children: ReactNode;
  },
) {
  return phone
    ? (
      <div className="flex flex-col gap-4" data-testid="machine-models-filters">
        {children}
      </div>
    )
    : <div className="flex flex-wrap items-center gap-4">{children}</div>;
}

function ModelsEmpty(
  { title, description, action }: {
    readonly title: string;
    readonly description?: string;
    readonly action?: ReactNode;
  },
) {
  return (
    <Empty data-state="empty" className="gap-3 p-6 md:p-6">
      <EmptyHeader>
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {description
          ? <EmptyDescription>{description}</EmptyDescription>
          : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

/** The muted line under a model's name: why it is in trouble, or when it last answered. */
function noteLine(
  route: RouteFacts,
  health: { reason: string | null; reasonSince: string | null } | null,
  say: Say,
  time: (value: string) => string,
  isAdmin: boolean,
): string | undefined {
  const note = modelNote(route, health);
  if (note.kind === "answered") {
    return say("machines.models.note.answered", {
      time: time(note.at),
    });
  }
  if (note.kind === "revoked") {
    return say(
      isAdmin
        ? "machines.models.note.revoked"
        : "machines.models.note.revokedMember",
    );
  }
  if (note.kind === "trouble") {
    const reason = say(`machines.models.reason.${note.reason}`);
    return note.since === null
      ? say("machines.models.note.troubleNoTime", { reason })
      : say("machines.models.note.trouble", {
        reason,
        time: time(note.since),
      });
  }
  return undefined;
}
