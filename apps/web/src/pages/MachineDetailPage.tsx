import { checkAgentsNow, checkSettled } from "./machine-agent-check.ts";
import {
  canTakeWork,
  failedChecksBesideSignIn,
  lastDetectedAt,
  onlyModelChecks,
} from "./machine-agent-status.ts";
import { type AgentsRead, MachineAgents } from "./MachineAgents.tsx";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Breadcrumbs,
  PageHeader,
  SettingsContent,
} from "@/components/ui/page-header";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LoadFailedState } from "@/components/load-failed";
import { LoaderCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HelpTip } from "../components/help-tip.tsx";
import { ArtifactAlertDialog, ArtifactNotice } from "./ArtifactPublish.tsx";
import type { MessageArguments, MessageKey, Translator } from "@bakery/i18n";
import { useBakeryApi } from "../api/context.tsx";
import {
  dispatchBlockersQueryOptions,
  effectiveAccessQueryOptions,
  modelProviderAccountsQueryOptions,
  workerAttemptsQueryOptions,
  workerComponentsListQueryOptions,
  workerEnrollmentQueryOptions,
  workerProviderBindingsListQueryOptions,
  workerQueryOptions,
} from "../api/query.ts";
import {
  asyncKindForConnectivity,
  asyncKindForError,
  failureStatus,
  isForbiddenFailure,
} from "../app/async-state.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { MACHINES_HOME } from "../shell/breadcrumb-paths.ts";
import { formatMachineDate } from "./MachinesPage.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { MachineLoading } from "./MachineLoading.tsx";
import { useShellViewport } from "../app/responsive.ts";
import { useNow } from "../app/use-now.ts";
import { timeAgo } from "./batches/batch-display.ts";
import { bannerBodyKey, bannerTitle } from "./machine-wording.tsx";
import { MachineRepair, type RepairIssued } from "./MachineRepair.tsx";
import { issueRepair } from "./machine-repair.ts";
import { CodingAgentBanner, useAgentSignIn } from "./CodingAgents.tsx";
import { MachineAccounts } from "./MachineAccounts.tsx";
import { MachineModels } from "./MachineModels.tsx";
import { MachineChecks } from "./MachineChecks.tsx";
import { MachineTabs } from "./MachineTabs.tsx";
import { MachinePanel } from "./MachinePanel.tsx";
import { useSoftwareChange } from "./machine-software-change.ts";
import { useAgentSettings } from "./machine-agent-settings.ts";
import { AutoUpdateConfirm } from "./AutoUpdateConfirm.tsx";
import { SoftwareConfirm } from "./MachineSoftwareChange.tsx";
import { isUnderway } from "./machine-maintenance.ts";
import { accountLines } from "./machine-accounts.ts";
import { useAccountActions } from "./machine-account-actions.ts";
import { MachineWork } from "./MachineWork.tsx";
import {
  agentNeedingSignIn,
  agentOfFailedChecks,
  agentRows,
  failedModelCheckAgents,
  pageBadge,
} from "./machine-agents.ts";
import {
  type BannerFix,
  bannerFix,
  controlMode,
  MACHINE_MODES,
  type MachineMode,
  modeStatus,
  pausedWork,
  type PausedWork,
} from "./machine-page-state.ts";
import {
  checkCounts,
  type CodingAgent,
  codingAgents,
  hasReportedInventory,
  machineBadge,
  machineBadgeTone,
  machineChip,
  machineReason,
  requestedMode,
} from "./machine-state.ts";
import { installState } from "./machine-wizard.ts";
import { hasSetupSteps, processorLabel } from "./machine-systems.ts";
import { workerVersionDescription } from "./machine-worker-version.ts";
import { isUuid } from "@bakery/contracts/contracts";
import { LoadFailed, useOffline } from "../shell/offline-read.tsx";

function message(
  translate: Translator,
  key: string,
  arguments_?: MessageArguments,
): string {
  return translate(key as MessageKey, arguments_);
}

function pausedWorkText(
  translate: Translator,
  locale: string,
  paused: PausedWork,
): string {
  const names = paused.needs.map((need) =>
    need.kind === "agent"
      ? message(translate, `machines.agent.${need.agent}`)
      : need.id
  );
  const list = new Intl.ListFormat(locale, { type: "disjunction" }).format(
    names,
  );
  return message(translate, paused.messageKey, { what: list, agents: list });
}

/** The banner kinds whose body says something the title does not. */
const BANNER_BODY: ReadonlySet<string> = new Set([
  "offline",
  "stale",
  "paused",
  "needsAttention",
]);

const CHECK_IN_REFRESH_MS = 30_000;

const TONE_CLASS = {
  neutral: "text-foreground/70",
  success: "bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  warning: "bg-amber-500/10 text-amber-900 dark:text-amber-200",
  danger: "",
} as const;

function StatTile(
  { label, value }: { readonly label: string; readonly value: ReactNode },
) {
  return (
    <section className="flex flex-col gap-0.5" data-slot="stat-tile">
      <div className="text-xs text-muted-foreground">
        <span>{label}</span>
      </div>
      <div className="text-sm font-medium tabular-nums">{value}</div>
    </section>
  );
}

function ToneBadge(
  { tone, children }: Readonly<{
    tone: keyof typeof TONE_CLASS;
    children: ReactNode;
  }>,
) {
  return (
    <Badge
      data-ui-component="badge"
      data-variant={tone}
      variant={tone === "danger" ? "destructive" : "secondary"}
      className={TONE_CLASS[tone]}
    >
      {children}
    </Badge>
  );
}

function dateLabel(
  value: string | null | undefined,
  locale: string,
  timeZone: string,
  translate: Translator,
): string {
  return formatMachineDate(
    value,
    locale,
    timeZone,
    message(translate, "machines.never"),
  );
}

export function MachineDetailPage(
  {
    machineId,
    signInAgent,
    tab = "overview",
    justAdded = false,
    focusChecks = false,
  }: {
    readonly tab?: "overview" | "accounts" | "models" | "checks" | "work";
    readonly focusChecks?: boolean;
    /** True when the Models tab was reached by saving a new model, which it says once. */
    readonly justAdded?: boolean;
    readonly machineId: string;
    /** An agent whose sign-in dialog should open on arrival (the wizard's last button). */
    readonly signInAgent?: CodingAgent;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const worker = useQuery(workerQueryOptions(api, scope, machineId));
  const browserOffline = useOffline();
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const canSignIn = isAdmin ||
    access.data?.capabilities.includes("providerAccount:manageOwn") === true;
  const me = useSession().identity?.principalId ?? null;
  const blockers = useQuery(
    dispatchBlockersQueryOptions(api, scope, machineId),
  );
  const softwareChange = useSoftwareChange(machineId);
  const agentSettings = useAgentSettings(machineId, isAdmin);
  const [componentCursor, setComponentCursor] = useState<string | null>(null);
  const components = useQuery(
    workerComponentsListQueryOptions(api, scope, machineId),
  );
  const componentContinuation = useQuery({
    ...workerComponentsListQueryOptions(api, scope, machineId),
    queryKey: [
      ...workerComponentsListQueryOptions(api, scope, machineId).queryKey,
      componentCursor,
    ] as const,
    queryFn: ({ signal }) =>
      api.workerComponents.list({
        organizationId: scope.organizationId ?? "",
        id: machineId,
        cursor: componentCursor ?? undefined,
        limit: 100,
        signal,
      }).then((result) => {
        if (result.ok) return result.data;
        throw result.error;
      }),
    enabled: Boolean(scope.organizationId && componentCursor),
  });
  const providersOptions = workerProviderBindingsListQueryOptions(
    api,
    scope,
    machineId,
  );
  const providers = useQuery({
    ...providersOptions,
    enabled: canSignIn && worker.data !== undefined &&
      worker.data.status !== "revoked" && providersOptions.enabled,
  });
  const accounts = useQuery({
    ...modelProviderAccountsQueryOptions(api, scope),
    enabled: canSignIn && worker.data !== undefined &&
      worker.data.status !== "revoked",
  });
  useEffect(() => {
    setComponentCursor(null);
  }, [scope.organizationId, machineId]);
  const [repairToken, setRepairToken] = useState<RepairIssued | null>(null);
  const [repairNow, setRepairNow] = useState(() => Date.now());
  useEffect(() => {
    if (repairToken === null) return;
    const timer = setInterval(() => setRepairNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [repairToken]);
  const [repairEnrollmentId, setRepairEnrollmentId] = useState<string | null>(
    null,
  );
  const repairEnrollment = useQuery({
    ...workerEnrollmentQueryOptions(
      api,
      scope,
      repairEnrollmentId ?? "",
    ),
    enabled: Boolean(repairEnrollmentId),
  });
  const [repairFailed, setRepairFailed] = useState(false);
  const repairState = repairToken
    ? installState(
      repairEnrollment.data ??
        { state: "pending", expiresAt: repairToken.expiresAt },
      repairNow,
    )
    : null;
  useEffect(() => {
    if (repairEnrollment.data?.state !== "consumed") return;
    setRepairToken(null);
    setRepairEnrollmentId(null);
    void queryClient.invalidateQueries({
      queryKey: [
        "protected",
        scope.sessionGeneration,
        scope.organizationId ?? "none",
        "workers.get",
      ],
    });
  }, [
    queryClient,
    repairEnrollment.data?.state,
    scope.organizationId,
    scope.sessionGeneration,
  ]);
  const connectivity = useConnectivity({
    refetch: worker.refetch,
    refetching: worker.isFetching,
    dataUpdatedAt: worker.dataUpdatedAt,
  });
  const offline = connectivity === "offline";
  const organizationId = scope.organizationId;
  const formatDate = (value: string) =>
    dateLabel(value, locale, timeZone, translate);
  const repair = async () => {
    if (!organizationId) return;
    setRepairFailed(false);
    const result = await issueRepair(api, organizationId, machineId);
    if (!result.ok) {
      setRepairFailed(true);
      return;
    }
    setRepairEnrollmentId(result.data.enrollmentId);
    setRepairNow(Date.now());
    setRepairToken({
      enrollmentId: result.data.enrollmentId,
      enrollmentToken: result.data.enrollmentToken,
      command: result.data.command,
      expiresAt: result.data.expiresAt,
      workerReleaseState: result.data.workerReleaseState,
      workerRelease: result.data.workerRelease,
      issuedAt: Date.now(),
    });
    await queryClient.invalidateQueries({
      queryKey: workerQueryOptions(api, scope, machineId).queryKey,
    });
  };
  const workerData = worker.data;
  const componentItems = [
    ...(components.data?.items ?? []),
    ...(componentContinuation.data?.items ?? []),
  ];
  const nextComponentCursor = componentContinuation.data?.nextCursor ??
    components.data?.nextCursor;
  const providerItems = providers.data?.items ?? [];
  const refuses = useAccessRefusal();
  const forbidden = worker.isError && refuses(worker.error);
  const workerErrorKind = worker.isError
    ? asyncKindForError(worker.error)
    : null;
  const machineTitle = workerData?.name ??
    message(translate, "machines.detail.title");
  const attention = useInfiniteQuery(
    workerAttemptsQueryOptions(api, scope, machineId, "needs_attention"),
  );
  const needsLook =
    attention.data?.pages.flatMap((page) => page.items).length ??
      0;
  const needsLookHasMore = attention.hasNextPage;
  const missing = !isUuid(machineId) ||
    (!forbidden && worker.isError && failureStatus(worker.error) === 404);
  const blocking = worker.data && worker.data.status !== "revoked"
    ? checkCounts(worker.data)
    : { failed: 0, unchecked: 0 };
  const [modeNote, setModeNote] = useState<
    | { kind: "saved"; mode: MachineMode }
    | { kind: "conflict" }
    | { kind: "failed" }
    | null
  >(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [retireOpen, setRetireOpen] = useState(false);
  const [retireFailed, setRetireFailed] = useState(false);
  const refreshMachine = async () => {
    for (
      const family of [
        "workers.get",
        "workers.list",
        "machines.dispatchBlockers",
        "workerProviderBindings.list",
        "workerComponents.list",
      ]
    ) {
      await queryClient.invalidateQueries({
        queryKey: [
          "protected",
          scope.sessionGeneration,
          scope.organizationId ?? "none",
          family,
        ],
      });
    }
  };
  const agents = agentRows(
    workerData ? codingAgents(workerData.capabilities) : [],
    providerItems,
    componentItems,
    failedModelCheckAgents(workerData?.failedCheckIds),
    hasReportedInventory(workerData),
  );
  const agentsRead: AgentsRead = components.isError ||
      canSignIn && providers.isError
    ? canSignIn && providers.isError && isForbiddenFailure(providers.error)
      ? "forbidden"
      : "failed"
    : components.isPending || canSignIn && providers.isPending
    ? "loading"
    : "ready";
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const readDetectedAt = async () => {
    const read = await components.refetch();
    return lastDetectedAt(agentRows([], [], read.data?.items ?? []));
  };
  const checkNow = {
    running: checking,
    failed: checkFailed,
    run: () => {
      if (!organizationId || checking) return;
      setChecking(true);
      setCheckFailed(false);
      void checkSettled(
        () =>
          checkAgentsNow(
            api,
            { organizationId, id: machineId },
            readDetectedAt,
          ),
        refreshMachine,
      ).then((checked) => {
        setCheckFailed(!checked);
        setChecking(false);
      });
    },
  };
  const accountLinesNow = accountLines(agents, accounts.data?.items ?? [], me);
  const accountsRead = access.isPending
    ? "loading"
    : !canSignIn
    ? "ready"
    : accounts.isError || providers.isError
    ? "failed"
    : accounts.isPending || providers.isPending || components.isPending
    ? "loading"
    : "ready";
  const agentAccess = workerData?.status === "revoked"
    ? "readOnly"
    : canSignIn
    ? "full"
    : "adminOnly";
  const navigate = useNavigate();
  const signIn = useAgentSignIn({
    api,
    organizationId: organizationId ?? "",
    machineId,
    offline,
    machineName: machineTitle,
    translate,
    onChanged: refreshMachine,
  });
  const accountActions = useAccountActions({
    api,
    organizationId: organizationId ?? "",
    machineId,
    onChanged: refreshMachine,
  });
  // The wizard's last button lands here with the agent whose sign-in to open.
  const openedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!signInAgent || agentAccess !== "full" || providers.isPending) return;
    if (openedFor.current === `${machineId}:${signInAgent}`) return;
    const row = agents.find((entry) => entry.agent === signInAgent);
    if (!row) return;
    openedFor.current = `${machineId}:${signInAgent}`;
    // The address has done its job: a reload must not start another sign-in.
    void navigate({
      to: "/machines/$machineId",
      params: { machineId },
      search: {},
      replace: true,
    });
    if (
      (row.state === "notSignedIn" || row.state === "signedOut") &&
      (row.binding !== null || row.componentKey !== null)
    ) {
      signIn.signIn(row);
    }
  });
  const bannerAgent = agentAccess === "full"
    ? agentNeedingSignIn(agents)
    : null;
  const componentsRead = !components.isPending && !components.isError;
  const agentsKnown = agentAccess === "full" && !providers.isPending &&
    !providers.isError && componentsRead;
  const headerBadge = workerData
    ? pageBadge(
      machineBadge(workerData),
      agentAccess === "adminOnly"
        ? agents.filter((row) => row.detected !== null)
        : agents,
      agentAccess === "adminOnly" ? componentsRead : agentsKnown,
    )
    : "checking";
  const updating = isUnderway(softwareChange.card) &&
    (headerBadge === "ready" || headerBadge === "checking");
  const headerChip = headerBadge === "finishing" && workerData
    ? machineChip(workerData)
    : { key: `machines.badge.${headerBadge}`, values: undefined };
  const changeMode = async (mode: MachineMode): Promise<boolean> => {
    if (!organizationId || !workerData) return false;
    setModeBusy(true);
    setModeNote(null);
    const result = await api.workers.update({
      organizationId,
      id: machineId,
      input: { status: modeStatus(mode) },
      version: workerData.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setModeBusy(false);
    if (result.ok) {
      setModeNote({ kind: "saved", mode });
    } else {
      const conflict = result.error.kind === "problem" &&
        (result.error.problem.status === 409 ||
          result.error.problem.status === 412);
      setModeNote({ kind: conflict ? "conflict" : "failed" });
    }
    await refreshMachine();
    return result.ok;
  };
  const [focusBanner, setFocusBanner] = useState(false);
  const finishInstead = async () => {
    if (!(await changeMode("draining"))) return;
    setRetireOpen(false);
    setFocusBanner(true);
  };
  const retire = async () => {
    if (!organizationId || !workerData) return;
    setRetireFailed(false);
    const result = await api.workers.revoke({
      organizationId,
      id: machineId,
      version: workerData.version,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!result.ok) {
      setRetireFailed(true);
      return;
    }
    setRetireOpen(false);
    setModeNote(null);
    await refreshMachine();
  };
  const reason = workerData ? machineReason(workerData) : null;
  // A retired machine shows its header, the one banner and what Bakery knows about it: no empty Checks or Coding agents.
  const isRetired = reason?.kind === "retired";
  useEffect(() => {
    if (tab === "accounts" && isRetired) {
      void navigate({
        to: "/machines/$machineId",
        params: { machineId },
        search: {},
        replace: true,
      });
    }
  }, [tab, isRetired, machineId, navigate]);
  // One problem, one banner: failed checks that are only an agent's sign-in are that agent's banner.
  const signInBanner = agentsKnown && reason?.kind === "signedOut"
    ? agentNeedingSignIn(agents)
    : agentsKnown && reason?.kind === "checkFailed" &&
        workerData && Array.isArray(workerData.failedCheckIds)
    ? agentOfFailedChecks(workerData.failedCheckIds, agents)
    : null;
  const failedBesideSignIn = workerData && !components.isPending
    ? failedChecksBesideSignIn(workerData, agents)
    : null;
  const problem = failedBesideSignIn ?? reason;
  const signInSaysIt = signInBanner !== null && failedBesideSignIn === null;
  const bannerSaysMode = reason !== null && signInBanner === null &&
    (reason.kind === "paused" || reason.kind === "finishing");
  useEffect(() => {
    if (!focusBanner || !bannerSaysMode) return;
    const problem = document.querySelector<HTMLElement>(
      '[data-testid="machine-problem-banner"]',
    );
    if (problem === null) return;
    problem.setAttribute("tabindex", "-1");
    problem.scrollIntoView({ block: "start" });
    problem.focus({ preventScroll: true });
    setFocusBanner(false);
  }, [focusBanner, bannerSaysMode]);
  const noCodingAgent = componentsRead && agents.length === 0 &&
    hasReportedInventory(workerData);
  const emptyAgentsSaysIt = noCodingAgent && problem?.kind === "checkFailed" &&
    onlyModelChecks(workerData?.failedCheckIds);
  // The agent the coding-agent banner names, if that banner is drawn.
  const agentBannerRow = (!reason && bannerAgent) || signInBanner
    ? (signInBanner ?? bannerAgent!)
    : null;
  const signingInStep = signIn.pending !== null &&
      agentBannerRow?.agent === signIn.pending.agent
    ? signIn.pending.step
    : null;
  const signingInBadge = signingInStep !== null &&
    (headerBadge === "needsAttention" || headerBadge === "signedOut");
  const wantedFix: BannerFix | null = problem ? bannerFix(problem) : null;
  // A system with no set-up steps cannot be set up again, so it is not offered, and no setup code is made.
  const canSetUpAgain = workerData ? hasSetupSteps(workerData.os) : true;
  // Taking work again and setting it up again change the machine: administrators only.
  const fix: BannerFix | null = wantedFix === "setUpAgain" &&
      (!canSetUpAgain || repairToken !== null)
    ? null
    : wantedFix === "seeChecks" || isAdmin
    ? wantedFix
    : null;
  const runFix = (kind: BannerFix) => {
    if (kind === "takeWork") void changeMode("accepting");
    else if (kind === "setUpAgain") void repair();
    else {
      void navigate({
        to: "/machines/$machineId/checks",
        params: { machineId },
        search: { focus: "checks" },
      });
    }
  };
  const currentMode = workerData && !isRetired
    ? controlMode(requestedMode(workerData))
    : null;
  const modeControl = isAdmin && workerData && currentMode !== null
    ? (
      <div className="flex flex-col gap-2" data-testid="machine-mode">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">
            {message(translate, "machines.mode.label")}
          </p>
          <HelpTip label={message(translate, "machines.mode.helpLabel")}>
            {message(translate, "machines.mode.help")}
          </HelpTip>
        </div>
        <ToggleGroup
          aria-label={message(translate, "machines.mode.label")}
          data-name="machine-mode"
          type="single"
          variant="outline"
          disabled={modeBusy}
          value={currentMode}
          onValueChange={(value) => {
            if (value === "") return;
            void changeMode(value as MachineMode);
          }}
          className="flex-wrap self-start"
        >
          {MACHINE_MODES.map((mode) => (
            <ToggleGroupItem
              key={mode}
              value={mode}
              disabled={offline}
              className="pointer-coarse:h-11"
            >
              {message(translate, `machines.mode.${mode}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    )
    : null;
  const modeNoticeLine = isAdmin && modeNote &&
      !(modeNote.kind === "saved" && bannerSaysMode)
    ? (
      <div data-testid="machine-mode-note">
        <ArtifactNotice
          tone={modeNote.kind === "saved"
            ? "success"
            : modeNote.kind === "conflict"
            ? "warning"
            : "error"}
        >
          {modeNote.kind === "saved"
            ? message(translate, `machines.mode.saved.${modeNote.mode}`)
            : message(translate, `machines.mode.${modeNote.kind}`)}
        </ArtifactNotice>
      </div>
    )
    : null;
  const connectivityBanner = Boolean(asyncKindForConnectivity(connectivity)) &&
    !(browserOffline && worker.isPending);
  const phone = useShellViewport() === "phone";
  const now = useNow(CHECK_IN_REFRESH_MS);
  const setUpAgain = isRetired && fix === "setUpAgain"
    ? (
      <Button
        variant="outline"
        disabled={offline}
        onClick={() => runFix("setUpAgain")}
      >
        {message(translate, "machines.banner.fix.setUpAgain")}
      </Button>
    )
    : null;
  const headerControl = modeControl ?? setUpAgain;
  const workNote = needsLook === 0 ? undefined : message(
    translate,
    needsLookHasMore
      ? "machines.tabs.workNeedsLookMore"
      : "machines.tabs.workNeedsLook",
    { count: needsLook },
  );
  const checksNote = blocking.failed + blocking.unchecked === 0
    ? undefined
    : message(
      translate,
      blocking.failed > 0
        ? "machines.tabs.checksFailed"
        : "machines.tabs.checksUnchecked",
      { count: blocking.failed || blocking.unchecked },
    );
  const readouts = workerData && !missing
    ? (
      <div
        className="flex flex-wrap items-center gap-6 pt-2 pb-4"
        data-ui-region="machine-readouts"
      >
        {isRetired ? null : (
          <StatTile
            label={message(translate, "machines.readout.running")}
            value={message(translate, "machines.readout.runningValue", {
              running: workerData.activeAttemptCount,
              slots: workerData.slots,
            })}
          />
        )}
        <StatTile
          label={message(translate, "machines.readout.checkIn")}
          value={workerData.lastHeartbeatAt
            ? timeAgo(workerData.lastHeartbeatAt, now, locale)
            : message(translate, "machines.never")}
        />
        {!isAdmin && currentMode !== null
          ? (
            <StatTile
              label={message(translate, "machines.readout.mode")}
              value={message(translate, `machines.mode.${currentMode}`)}
            />
          )
          : null}
      </div>
    )
    : null;
  const problemTone = problem?.kind === "checkFailed" ||
      problem?.kind === "needsAttention"
    ? "error"
    : problem?.kind === "offline" || problem?.kind === "stale" ||
        problem?.kind === "signedOut"
    ? "warning"
    : "information";
  return (
    <>
      <ShellActiveNavigation id="machines" />
      <ShellSlot name="breadcrumbs">
        <Breadcrumbs
          aria-label={message(translate, "shell.navigation.breadcrumb")}
          items={[
            {
              href: MACHINES_HOME,
              label: message(translate, "shell.navigation.machines"),
            },
            { label: machineTitle },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="machine-detail-page" variant="wide">
        {missing ? null : (
          <PageHeader
            flush
            heroActions
            ruled={false}
            variant="list"
            title={machineTitle}
            subtitle={workerData
              ? isRetired && workerData.retirement
                ? message(
                  translate,
                  workerData.retirement.name
                    ? "machines.retired.by"
                    : "machines.retired.on",
                  {
                    name: workerData.retirement.name ?? "",
                    date: formatDate(workerData.retirement.at),
                  },
                )
                : message(translate, "machines.page.subtitle", {
                  os: message(translate, `machines.os.${workerData.os}`),
                  architecture: processorLabel(
                    workerData.os,
                    workerData.architecture,
                  ),
                })
              : undefined}
            summary={workerData
              ? (
                <ToneBadge
                  tone={updating || signingInBadge
                    ? "neutral"
                    : machineBadgeTone(headerBadge)}
                >
                  {updating
                    ? message(translate, "machines.badge.updating")
                    : signingInBadge
                    ? message(translate, "machines.badge.signingIn")
                    : message(translate, headerChip.key, headerChip.values)}
                </ToneBadge>
              )
              : null}
            actions={phone ? undefined : headerControl}
          />
        )}
        {readouts}
        {phone ? headerControl : null}
        {isRetired && !canSetUpAgain
          ? (
            <p className="text-sm text-foreground/70">
              {message(translate, "machines.retired.noInstaller")}
            </p>
          )
          : null}
        {modeNoticeLine}
        {connectivityBanner
          ? (
            <ArtifactNotice
              tone={connectivity === "offline" ? "warning" : "information"}
            >
              {offline && worker.data
                ? message(translate, "machines.offline.lastUpdated", {
                  time: formatDate(
                    new Date(worker.dataUpdatedAt).toISOString(),
                  ),
                })
                : message(translate, `machines.${connectivity}.description`)}
            </ArtifactNotice>
          )
          : null}
        {worker.isPending
          ? (
            <MachineLoading
              label={message(translate, "machines.loading")}
              page
            />
          )
          : forbidden
          ? <NoAccess page={message(translate, "machines.title")} />
          : missing
          ? (
            <LoadFailedState
              headingLevel={1}
              variant="page"
              title={message(translate, "machines.missing.title")}
              description={message(translate, "machines.missing.description")}
              action={
                <Button
                  variant="outline"
                  onClick={() =>
                    void navigate(leaveDeadEnd({ to: "/machines" }))}
                >
                  {message(translate, "machines.missing.back")}
                </Button>
              }
            />
          )
          : worker.isError
          ? (
            <LoadFailed
              error={worker.error}
              title={message(
                translate,
                workerErrorKind === "offline"
                  ? "machines.offline.title"
                  : "machines.error.title",
              )}
              description={message(
                translate,
                workerErrorKind === "offline"
                  ? "machines.offline.description"
                  : "machines.error.description",
              )}
              action={
                <Button
                  variant="outline"
                  onClick={() => void worker.refetch()}
                >
                  {message(translate, "machines.retry")}
                </Button>
              }
            />
          )
          : workerData
          ? (
            <>
              {problem && !isRetired && !signInSaysIt && !emptyAgentsSaysIt
                ? (
                  <div
                    data-testid="machine-problem-banner"
                    data-variant={problemTone}
                  >
                    <ArtifactNotice
                      tone={problemTone}
                      action={fix
                        ? (
                          <Button
                            variant="outline"
                            aria-busy={modeBusy || undefined}
                            disabled={modeBusy ||
                              offline && fix !== "seeChecks"}
                            onClick={() => runFix(fix)}
                          >
                            {modeBusy
                              ? (
                                <LoaderCircleIcon
                                  aria-hidden="true"
                                  className="animate-spin"
                                />
                              )
                              : null}
                            {message(translate, `machines.banner.fix.${fix}`)}
                          </Button>
                        )
                        : undefined}
                    >
                      <div className="flex flex-col gap-2">
                        <p className="text-sm font-medium">
                          {bannerTitle(
                            problem,
                            failedBesideSignIn
                              ? { ...workerData, signedOutAgentKeys: [] }
                              : workerData,
                            translate,
                          )}
                        </p>
                        {BANNER_BODY.has(problem.kind)
                          ? (
                            <p className="text-sm">
                              {message(
                                translate,
                                bannerBodyKey(
                                  problem,
                                  workerData.unsettledAttemptCount,
                                ),
                                {
                                  count: workerData.unsettledAttemptCount ?? 0,
                                  time: formatDate(
                                    workerData.lastHeartbeatAt ?? "",
                                  ),
                                },
                              )}
                            </p>
                          )
                          : null}
                        {problem.kind === "checkFailed" && blockers.data
                          ? (
                            <p className="text-sm">
                              {blockers.data.allBlocked
                                ? message(
                                  translate,
                                  "machines.banner.wholeMachine",
                                )
                                : pausedWorkText(
                                  translate,
                                  locale,
                                  pausedWork(blockers.data.blockedCapabilities),
                                )}
                            </p>
                          )
                          : null}
                      </div>
                    </ArtifactNotice>
                  </div>
                )
                : null}
              {!connectivityBanner && ((!reason && bannerAgent) || signInBanner)
                ? (
                  <CodingAgentBanner
                    row={signInBanner ?? bannerAgent!}
                    translate={translate}
                    onGoToAccounts={isRetired || tab === "accounts"
                      ? null
                      : () =>
                        void navigate({
                          to: "/machines/$machineId/accounts",
                          params: { machineId },
                          search: {},
                        })}
                    signingInStep={signingInStep}
                    otherAgentReady={agents.some((entry) =>
                      entry.agent !== (signInBanner ?? bannerAgent!).agent &&
                      canTakeWork(entry)
                    )}
                  />
                )
                : null}
              {repairFailed
                ? (
                  <ArtifactNotice tone="error">
                    {message(translate, "machines.repair.failed")}
                  </ArtifactNotice>
                )
                : null}
              {repairToken
                ? (
                  <MachineRepair
                    key={repairToken.enrollmentId}
                    machine={workerData}
                    issued={repairToken}
                    expired={repairState === "expired" ||
                      repairState === "canceled"}
                    now={repairNow}
                    offline={offline}
                    onNewCommand={() => void repair()}
                    translate={translate}
                  />
                )
                : null}
              <MachineTabs
                aria-label={message(translate, "machines.tabs.label")}
                selectedId={tab}
                onSelect={(id) =>
                  void navigate(
                    id === "accounts"
                      ? {
                        to: "/machines/$machineId/accounts",
                        params: { machineId },
                        search: {},
                      }
                      : id === "work"
                      ? {
                        to: "/machines/$machineId/work",
                        params: { machineId },
                        search: {},
                      }
                      : id === "models"
                      ? {
                        to: "/machines/$machineId/models",
                        params: { machineId },
                        search: {},
                      }
                      : id === "checks"
                      ? {
                        to: "/machines/$machineId/checks",
                        params: { machineId },
                        search: {},
                      }
                      : {
                        to: "/machines/$machineId",
                        params: { machineId },
                        search: {},
                      },
                  )}
                tabs={[
                  {
                    id: "overview",
                    label: message(translate, "machines.tabs.overview"),
                    content: tab === "overview"
                      ? (
                        <div className="flex flex-col gap-6">
                          {!isRetired
                            ? (
                              <MachineAgents
                                rows={agents}
                                read={agentsRead}
                                onRetry={() => {
                                  void components.refetch();
                                  if (isAdmin) void providers.refetch();
                                }}
                                machineName={machineTitle}
                                isAdmin={isAdmin}
                                canSignIn={canSignIn}
                                offline={offline ||
                                  machineBadge(workerData) === "offline"}
                                lastReportedAt={workerData.lastHeartbeatAt ??
                                  null}
                                bannerAgent={agentBannerRow?.agent ?? null}
                                signIn={signIn}
                                checkNow={checkNow}
                                change={softwareChange}
                                settings={agentSettings}
                                formatTime={formatDate}
                                translate={translate}
                              />
                            )
                            : null}
                          <MachinePanel
                            title={message(translate, "machines.about.title")}
                            testId="machine-about"
                          >
                            <DescriptionList>
                              <DescriptionItem
                                title={message(
                                  translate,
                                  "machines.about.system",
                                )}
                                description={message(
                                  translate,
                                  `machines.os.${workerData.os}`,
                                )}
                              />
                              <DescriptionItem
                                title={message(
                                  translate,
                                  "machines.about.processor",
                                )}
                                description={processorLabel(
                                  workerData.os,
                                  workerData.architecture,
                                )}
                              />
                              <DescriptionItem
                                title={message(
                                  translate,
                                  "machines.about.slots",
                                )}
                                description={String(workerData.slots)}
                              />
                              <DescriptionItem
                                title={message(
                                  translate,
                                  "machines.about.worker",
                                )}
                                description={workerVersionDescription(
                                  workerData,
                                  translate,
                                )}
                              />
                            </DescriptionList>
                          </MachinePanel>
                          {isAdmin && workerData.status !== "revoked"
                            ? (
                              <MachinePanel
                                title={message(
                                  translate,
                                  "machines.retire.title",
                                )}
                                testId="machine-retire"
                              >
                                <p className="text-sm text-foreground/70">
                                  {message(
                                    translate,
                                    canSetUpAgain
                                      ? "machines.retire.description"
                                      : "machines.retire.descriptionNoAgain",
                                  )}
                                </p>
                                <div className="flex flex-wrap items-center gap-2">
                                  <Button
                                    variant="destructive"
                                    disabled={offline}
                                    onClick={() => {
                                      setRetireFailed(false);
                                      setRetireOpen(true);
                                    }}
                                  >
                                    {message(
                                      translate,
                                      "machines.retire.button",
                                    )}
                                  </Button>
                                </div>
                                <ArtifactAlertDialog
                                  open={retireOpen}
                                  onOpenChange={setRetireOpen}
                                  title={message(
                                    translate,
                                    "machines.retire.dialogTitle",
                                    {
                                      name: workerData.name,
                                    },
                                  )}
                                  cancelAction={
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Button
                                        variant="outline"
                                        onClick={() => setRetireOpen(false)}
                                      >
                                        {message(
                                          translate,
                                          "machines.retire.cancel",
                                        )}
                                      </Button>
                                      {requestedMode(workerData) === "draining"
                                        ? null
                                        : (
                                          <Button
                                            variant="outline"
                                            aria-busy={modeBusy || undefined}
                                            disabled={modeBusy || offline}
                                            onClick={() => void finishInstead()}
                                          >
                                            {modeBusy
                                              ? (
                                                <LoaderCircleIcon
                                                  aria-hidden="true"
                                                  className="animate-spin"
                                                />
                                              )
                                              : null}
                                            {message(
                                              translate,
                                              "machines.retire.finishInstead",
                                            )}
                                          </Button>
                                        )}
                                    </div>
                                  }
                                  confirmAction={
                                    <Button
                                      variant="destructive"
                                      disabled={offline}
                                      onClick={() => void retire()}
                                    >
                                      {message(
                                        translate,
                                        "machines.retire.confirm",
                                      )}
                                    </Button>
                                  }
                                >
                                  <div className="flex flex-col gap-2">
                                    {offline
                                      ? (
                                        <ArtifactNotice tone="warning">
                                          {message(
                                            translate,
                                            "machines.offline.now",
                                          )}
                                        </ArtifactNotice>
                                      )
                                      : null}
                                    <p className="text-sm">
                                      {message(
                                        translate,
                                        "machines.retire.dialogBody",
                                      )}
                                    </p>
                                    <RetireWarning
                                      unfinished={workerData
                                        .unsettledAttemptCount}
                                      finishing={requestedMode(workerData) ===
                                        "draining"}
                                      translate={translate}
                                    />
                                    <p className="text-sm">
                                      {message(
                                        translate,
                                        canSetUpAgain
                                          ? "machines.retire.dialogAgain"
                                          : "machines.retire.dialogNoAgain",
                                      )}
                                    </p>
                                    {retireFailed
                                      ? (
                                        <ArtifactNotice tone="error">
                                          {message(
                                            translate,
                                            "machines.retire.failed",
                                          )}
                                        </ArtifactNotice>
                                      )
                                      : null}
                                  </div>
                                </ArtifactAlertDialog>
                              </MachinePanel>
                            )
                            : null}
                        </div>
                      )
                      : null,
                  },
                  {
                    id: "work",
                    label: message(translate, "machines.tabs.work"),
                    note: workNote,
                    badge: workNote === undefined
                      ? undefined
                      : <ToneBadge tone="warning">{workNote}</ToneBadge>,
                    content: tab === "work"
                      ? (
                        <MachineWork
                          machineId={machineId}
                          connectivity={workerData.connectivity ?? "stale"}
                          lastHeartbeatAt={workerData.lastHeartbeatAt}
                        />
                      )
                      : null,
                  },
                  {
                    id: "checks",
                    label: message(translate, "machines.tabs.checks"),
                    note: checksNote,
                    badge: checksNote === undefined ? undefined : (
                      <ToneBadge
                        tone={blocking.failed > 0 ? "danger" : "warning"}
                      >
                        {checksNote}
                      </ToneBadge>
                    ),
                    content: tab === "checks"
                      ? (
                        <MachineChecks
                          blockers={blockers}
                          noCodingAgent={noCodingAgent}
                          reported={workerData.checks ?? []}
                          reachable={workerData.connectivity === "online"}
                          formatDate={formatDate}
                          components={components}
                          componentItems={componentItems}
                          nextComponentCursor={nextComponentCursor}
                          componentContinuation={componentContinuation}
                          onLoadMore={setComponentCursor}
                          isRetired={isRetired}
                          focusChecks={focusChecks}
                          change={softwareChange}
                          machine={workerData.name}
                          isAdmin={isAdmin}
                          offline={machineBadge(workerData) === "offline"}
                        />
                      )
                      : null,
                  },
                  ...(isRetired ? [] : [{
                    id: "accounts",
                    label: message(translate, "machines.tabs.accounts"),
                    content: tab === "accounts"
                      ? (
                        <MachineAccounts
                          machineId={machineId}
                          machineName={machineTitle}
                          lines={accountLinesNow}
                          read={accountsRead}
                          retry={() => {
                            void accounts.refetch();
                            void providers.refetch();
                            void components.refetch();
                          }}
                          canSignIn={canSignIn}
                          offline={offline ||
                            machineBadge(workerData) === "offline"}
                          signIn={signIn}
                          actions={accountActions}
                          isAdmin={isAdmin}
                        />
                      )
                      : null,
                  }]),
                  {
                    id: "models",
                    label: message(translate, "machines.tabs.models"),
                    content: tab === "models"
                      ? (
                        <MachineModels
                          machineId={machineId}
                          isAdmin={isAdmin}
                          offline={offline}
                          agents={agents}
                          bindings={providers.data
                            ? {
                              state: "ready",
                              ids: new Set(
                                providers.data.items.map((item) => item.id),
                              ),
                            }
                            : providers.isError
                            ? { state: "failed" }
                            : providers.fetchStatus === "idle"
                            // Not asked for: a machine that is no longer in use has no sign-ins to read.
                            ? { state: "ready", ids: new Set<string>() }
                            : { state: "loading" }}
                          retryBindings={() => void providers.refetch()}
                          justAdded={justAdded}
                          readOnly={isRetired}
                          signInHref={`${MACHINES_HOME}/${machineId}`}
                        />
                      )
                      : null,
                  },
                ]}
              />
              {tab === "overview" && !isRetired
                ? (
                  <>
                    <SoftwareConfirm
                      change={softwareChange}
                      machine={workerData.name}
                      offline={machineBadge(workerData) === "offline"}
                    />
                    <AutoUpdateConfirm
                      settings={agentSettings}
                      machine={workerData.name}
                    />
                  </>
                )
                : null}
            </>
          )
          : null}
        {signIn.dialog}
      </SettingsContent>
    </>
  );
}

function RetireWarning(
  { unfinished, finishing, translate }: {
    unfinished: number | undefined;
    finishing: boolean;
    translate: Translator;
  },
) {
  if (unfinished === 0) return null;
  return (
    <>
      <p className="text-sm">
        {unfinished === undefined
          ? translate("machines.retire.ifRunning" as never)
          : translate("machines.retire.running" as never, {
            count: unfinished,
          })}
      </p>
      {finishing ? null : (
        <p className="text-sm">
          {translate("machines.retire.finishFirst" as never)}
        </p>
      )}
    </>
  );
}
