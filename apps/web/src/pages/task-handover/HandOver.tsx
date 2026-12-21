import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { PanelLink } from "../task-tools/PanelLink.tsx";
import { formatDate } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import {
  artifactQueryOptions,
  artifactVersionAmongQueryOptions,
  handoffManifestQueryOptions,
  storageFileAtVersionQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { failureStatus } from "../../app/async-state.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { OfflineRead, useOffline } from "../../shell/offline-read.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { stepLabels } from "../task-timeline.ts";
import { DocumentList } from "../task-given/DocumentList.tsx";
import { Notice } from "../task-conversation/Notice.tsx";
import {
  type CarryOn,
  carryOn,
  type ManifestView,
  outcomeUnknown,
  reasonKey,
  refusalOf,
  viewManifest,
} from "./model.ts";

export type HandOverStep = Readonly<{
  id: string;
  stepKey: string;
  iteration: number;
  status: string;
  handoffManifest: Readonly<{ id: string; status: string }> | null;
}>;

type PageNotice = Readonly<{
  stepId: string;
  tone: "warning" | "information";
  text: string;
}>;

const DECISIONS_SHOWN = 5;
const BUTTON = "pointer-coarse:h-11";
const CARD =
  "flex flex-col gap-3 rounded-lg border border-border bg-card p-3 text-sm text-card-foreground";
const SENTENCE_LINK =
  "rounded-sm underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50";
const PASSED_BADGE =
  "border-emerald-600/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-100";
const WARNING_BADGE =
  "border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-100";

export function HandOver(
  { taskId, runId, runVersion, steps, canControl, online }: {
    readonly taskId: string;
    readonly runId: string;
    readonly runVersion: number;
    readonly steps: readonly HandOverStep[];
    readonly canControl: boolean;
    readonly online: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const { translate: t } = useI18n();
  const offline = useOffline();
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [tries, setTries] = useState(0);
  const [mode, setMode] = useState<"exact" | "fresh">("exact");
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const alive = useRef(true);
  const opener = useRef<HTMLElement | null>(null);
  const pending = useRef<{ signature: string; key: string } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const offered = canControl
    ? steps.filter((step) =>
      step.status === "running" && step.handoffManifest?.status === "pending"
    )
    : [];
  const open = offered.find((step) => step.id === openStep) ?? null;
  const labels = stepLabels(t, steps);
  const manifest = useQuery({
    ...handoffManifestQueryOptions(
      api,
      scope,
      open?.handoffManifest?.id ?? "",
    ),
    enabled: open !== null && scope.organizationId !== null,
    staleTime: 0,
    refetchOnMount: "always",
  });

  const closeCard = () => {
    setOpenStep(null);
    setTries(0);
    setMode("exact");
    setProblem(null);
    pending.current = null;
    const button = opener.current;
    requestAnimationFrame(() => {
      if (button?.isConnected) button.focus();
    });
  };

  useEffect(() => {
    if (openStep === null || working || open !== null) return;
    setOpenStep(null);
    setProblem(null);
    pending.current = null;
  }, [openStep, working, open]);

  const refresh = async () => {
    try {
      await cache.invalidateQueries({
        predicate: ({ queryKey: key }) => {
          if (
            key[0] !== "protected" || key[1] !== scope.sessionGeneration ||
            key[2] !== scope.organizationId
          ) return false;
          if (key[3] === "handoffManifests.get") return true;
          const input = key[4];
          if (typeof input !== "object" || input === null) return false;
          return ("id" in input && input.id === taskId) ||
            ("taskId" in input && input.taskId === taskId) ||
            ("runId" in input && input.runId === runId);
        },
      });
    } catch {
      return;
    }
  };

  const view = manifest.data ? viewManifest(manifest.data.manifest) : null;
  const settledState: ReadState = manifest.data !== undefined
    ? manifest.data.status !== "pending"
      ? "gone"
      : view === null
      ? "failed"
      : "ok"
    : manifest.isError
    ? failureStatus(manifest.error) === 404 ? "gone" : "failed"
    : offline || manifest.fetchStatus === "paused"
    ? "offline"
    : "ok";
  const rereading = settledState !== "offline" && manifest.isPending &&
    tries > 0;
  const readState = rereading ? "failed" : settledState;
  const way: CarryOn | null = manifest.data && view
    ? carryOn(manifest.data, view)
    : null;

  const submit = async () => {
    const organizationId = scope.organizationId;
    if (
      open === null || open.handoffManifest === null || working ||
      organizationId === null || !online || manifest.data === undefined ||
      view === null || view.capturePaused
    ) return;
    const manifestId = open.handoffManifest.id;
    const input = way?.kind === "exact" ? { runVersion, mode } : { runVersion };
    const signature = JSON.stringify({ manifestId, input });
    const key = pending.current?.signature === signature
      ? pending.current.key
      : crypto.randomUUID();
    pending.current = { signature, key };
    setWorking(true);
    setProblem(null);
    const result = await api.continueHandoff({
      organizationId,
      manifestId,
      input,
      idempotencyKey: key,
    });
    if (!alive.current) return;
    setWorking(false);
    if (result.ok) {
      closeCard();
      setNotice(null);
      await refresh();
      return;
    }
    if (!outcomeUnknown(result.error)) pending.current = null;
    const refusal = refusalOf(result.error);
    if (refusal.where === "page") {
      closeCard();
      setNotice({
        stepId: open.id,
        tone: "warning",
        text: t(refusal.key as never),
      });
    } else {
      setProblem(t(refusal.key as never));
    }
    if (refusal.reload) void refresh();
  };

  if (offered.length === 0 && notice === null) return null;

  return (
    <div
      data-slot="handover"
      data-testid="handover"
      className="flex flex-col gap-3 font-sans text-sm text-foreground"
    >
      {offered.map((step) => {
        const isOpen = openStep === step.id;
        return (
          <div className="flex flex-col gap-3" key={step.id}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">
                {labels.get(step.id)!}
              </span>
              <Button
                variant="outline"
                size="sm"
                className={BUTTON}
                aria-expanded={isOpen}
                data-testid="handover-open"
                data-step-key={step.stepKey}
                disabled={working}
                onClick={(event) => {
                  if (isOpen) {
                    closeCard();
                    return;
                  }
                  opener.current = event.currentTarget;
                  setTries(0);
                  setMode("exact");
                  setProblem(null);
                  setNotice(null);
                  pending.current = null;
                  setOpenStep(step.id);
                }}
              >
                {t("tasks.run.handover.button")}
              </Button>
            </div>
            {isOpen
              ? (
                <Card
                  key={step.id}
                  stepName={labels.get(step.id)!}
                  loading={settledState !== "offline" && manifest.isPending &&
                    tries === 0}
                  readState={readState}
                  tries={tries}
                  retrying={manifest.isFetching}
                  onRetry={() => {
                    setTries((count) => count + 1);
                    void manifest.refetch();
                  }}
                  savedAt={step.handoffManifest?.status === "pending"
                    ? manifest.data?.createdAt ?? null
                    : null}
                  machine={manifest.data?.machineName ?? null}
                  view={view}
                  way={way}
                  mode={mode}
                  onMode={setMode}
                  online={online}
                  working={working}
                  problem={problem}
                  onKeep={closeCard}
                  onConfirm={() => void submit()}
                />
              )
              : null}
          </div>
        );
      })}
      {notice === null ? null : (
        <Notice
          data-testid="handover-notice"
          tone={notice.tone}
          action={
            <Button
              variant="ghost"
              size="icon-xs"
              className="pointer-coarse:size-11"
              aria-label="Dismiss notice"
              onClick={() => setNotice(null)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          }
        >
          {notice.text}
        </Notice>
      )}
    </div>
  );
}

type ReadState = "ok" | "gone" | "failed" | "offline";

function Card(
  {
    stepName,
    loading,
    readState,
    tries,
    retrying,
    onRetry,
    savedAt,
    machine,
    view,
    way,
    mode,
    onMode,
    online,
    working,
    problem,
    onKeep,
    onConfirm,
  }: {
    readonly stepName: string;
    readonly loading: boolean;
    readonly readState: ReadState;
    readonly tries: number;
    readonly retrying: boolean;
    readonly onRetry: () => void;
    readonly savedAt: string | null;
    readonly machine: string | null;
    readonly view: ManifestView | null;
    readonly way: CarryOn | null;
    readonly mode: "exact" | "fresh";
    readonly onMode: (mode: "exact" | "fresh") => void;
    readonly online: boolean;
    readonly working: boolean;
    readonly problem: string | null;
    readonly onKeep: () => void;
    readonly onConfirm: () => void;
  },
) {
  const { translate: t, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const wasRetrying = useRef(false);
  useEffect(() => {
    if (wasRetrying.current && !retrying) {
      const focused = document.activeElement;
      if (focused === null || focused === document.body) {
        document.getElementById("handover-retry")?.focus();
      }
    }
    wasRetrying.current = retrying;
  }, [retrying]);
  const opened = useRef(true);
  useEffect(() => {
    const heading = document.getElementById("handover-heading");
    if (heading === null) return;
    const focused = document.activeElement;
    const stays = opened.current || focused === null ||
      focused === document.body ||
      heading.closest('[data-testid="handover-card"]')?.contains(focused) ===
        true;
    opened.current = false;
    heading.setAttribute("tabindex", "-1");
    if (stays) heading.focus();
  }, [loading, readState]);
  const when = savedAt === null ? "" : formatDate(new Date(savedAt), locale, {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  const retryButton = (
    <Button
      id="handover-retry"
      data-testid="handover-retry"
      size="sm"
      className={BUTTON}
      aria-busy={retrying || undefined}
      disabled={retrying}
      onClick={onRetry}
    >
      {retrying
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {t("core.actions.retry")}
    </Button>
  );

  if (loading) {
    return (
      <div data-testid="handover-card" aria-busy="true" className={CARD}>
        <p role="status" className="text-muted-foreground">
          {t("tasks.run.handover.loading")}
        </p>
        <Skeleton aria-hidden="true" className="h-20 w-full" />
      </div>
    );
  }
  if (readState !== "ok" || view === null || way === null) {
    const failed = readState === "failed" || readState === "offline" ||
      view === null || way === null;
    const keepFailed = (
      <Button
        data-testid="handover-keep"
        variant="outline"
        size="sm"
        className={BUTTON}
        onClick={onKeep}
      >
        {t("tasks.run.handover.keep")}
      </Button>
    );
    return (
      <div data-testid="handover-card" className={CARD}>
        <h3 id="handover-heading" className="font-medium outline-none">
          {t("tasks.run.handover.title", { step: stepName })}
        </h3>
        {readState === "gone" || !failed
          ? (
            <p role="status" data-testid="handover-gone">
              {t("tasks.run.handover.gone")}
            </p>
          )
          : readState === "offline"
          ? <OfflineRead />
          : (
            <Notice
              key={tries}
              tone="warning"
              role="status"
              data-testid="handover-read-failed"
            >
              {t("tasks.run.handover.readFailed" as never)}
            </Notice>
          )}
        <div
          className={phone
            ? "flex flex-col gap-2 *:w-full"
            : "flex flex-wrap items-center justify-end gap-2"}
        >
          {phone && readState === "failed" ? retryButton : null}
          {keepFailed}
          {!phone && readState === "failed" ? retryButton : null}
        </div>
      </div>
    );
  }
  const blockedReason = !online
    ? t("tasks.run.handover.offline")
    : view.capturePaused
    ? t("tasks.run.handover.capturePaused")
    : null;
  const keepButton = (
    <Button
      data-testid="handover-keep"
      variant="outline"
      size="sm"
      className={cn(BUTTON, phone && "w-full")}
      disabled={working}
      onClick={onKeep}
    >
      {t("tasks.run.handover.keep")}
    </Button>
  );
  const confirmButton = (
    <Button
      data-testid="handover-confirm"
      size="sm"
      className={cn(BUTTON, phone && "w-full")}
      aria-busy={working || undefined}
      disabled={working}
      onClick={() => {
        if (blockedReason !== null) {
          document.getElementById("handover-blocked")?.focus();
          return;
        }
        onConfirm();
      }}
    >
      {working
        ? <LoaderCircleIcon aria-hidden="true" className="animate-spin" />
        : null}
      {t("tasks.run.handover.confirm")}
    </Button>
  );
  return (
    <div data-testid="handover-card" className={CARD}>
      <h3 id="handover-heading" className="font-medium outline-none">
        {t("tasks.run.handover.title", { step: stepName })}
      </h3>
      <p>
        {machine === null
          ? t("tasks.run.handover.leadNoMachine")
          : t("tasks.run.handover.lead", { machine })}
      </p>
      {way.kind === "exact"
        ? (
          <div data-testid="handover-choice" className="flex flex-col gap-2">
            <p id="handover-choice-legend" className="font-medium">
              {t("tasks.run.handover.choice.legend")}
            </p>
            <RadioGroup
              aria-labelledby="handover-choice-legend"
              className="gap-2"
              disabled={working}
              value={mode}
              onValueChange={(value) =>
                onMode(value === "fresh" ? "fresh" : "exact")}
            >
              <ModeOption
                value="exact"
                title={t("tasks.run.handover.choice.exact.title")}
                description={t("tasks.run.handover.choice.exact.body", {
                  time: when,
                })}
              />
              <ModeOption
                value="fresh"
                title={t("tasks.run.handover.choice.fresh.title")}
                description={t("tasks.run.handover.choice.fresh.body")}
              />
            </RadioGroup>
            {mode === "exact"
              ? (
                <p
                  data-testid="handover-exact-caption"
                  className="text-xs text-muted-foreground"
                >
                  {t("tasks.run.handover.exact.caption")}
                </p>
              )
              : null}
          </div>
        )
        : (
          <div data-testid="handover-way" data-way={way.kind}>
            <Notice tone="warning">
              <span className="flex flex-col gap-1">
                <span className="block font-medium">
                  {t("tasks.run.handover.fresh.title")}
                </span>
                <span className="block">
                  {t("tasks.run.handover.fresh.body")}
                </span>
                <span className="block">
                  {t("tasks.run.handover.fresh.why")}
                </span>
                <span className="block" data-testid="handover-reason">
                  {t(reasonKey(way.reason) as never, {
                    count: view.unconfirmedEffects,
                  })}
                </span>
              </span>
            </Notice>
          </div>
        )}
      <Given
        view={view}
        reasonIsOutside={way.kind === "fresh" &&
          way.reason === "effects_unresolved"}
      />
      {problem === null
        ? null
        : (
          <Notice tone="warning" data-testid="handover-problem">
            {problem}
          </Notice>
        )}
      {blockedReason === null ? null : (
        <div
          id="handover-blocked"
          tabIndex={-1}
          role="status"
          data-testid="handover-blocked"
          className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Notice tone="warning" role="none">{blockedReason}</Notice>
        </div>
      )}
      {phone
        ? (
          <>
            <div data-testid="handover-actions" className="flex flex-col gap-2">
              {confirmButton}
              {keepButton}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("tasks.run.handover.same")}
            </p>
          </>
        )
        : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              {t("tasks.run.handover.same")}
            </p>
            <div className="flex items-center gap-2">
              {keepButton}
              {confirmButton}
            </div>
          </div>
        )}
    </div>
  );
}

function ModeOption(
  { value, title, description }: {
    readonly value: "exact" | "fresh";
    readonly title: string;
    readonly description: string;
  },
) {
  const id = useId();
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-2.5 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-muted/50 has-disabled:cursor-default pointer-coarse:min-h-11">
      <RadioGroupItem
        value={value}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        className="mt-0.5"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-title`} className="font-medium">{title}</span>
        <span
          id={`${id}-description`}
          className="text-xs text-muted-foreground"
        >
          {description}
        </span>
      </span>
    </label>
  );
}

function Row(
  { title, children }: {
    readonly title: string;
    readonly children: ReactNode;
  },
) {
  return (
    <div className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
      <dt className="text-xs font-medium text-muted-foreground">{title}</dt>
      <dd className="flex flex-col gap-1">{children}</dd>
    </div>
  );
}

function Given(
  { view, reasonIsOutside }: {
    readonly view: ManifestView;
    readonly reasonIsOutside: boolean;
  },
) {
  const { translate: t } = useI18n();
  const [allDecisions, setAllDecisions] = useState(false);
  const decisions = allDecisions
    ? view.decisions
    : view.decisions.slice(0, DECISIONS_SHOWN);
  return (
    <dl
      data-testid="handover-given"
      className="flex flex-col divide-y divide-border"
    >
      <Row title={t("tasks.run.handover.next")}>
        <p>{view.goal}</p>
        <p>{view.nextAction}</p>
      </Row>
      {view.decisions.length === 0 ? null : (
        <Row
          title={t("tasks.run.handover.decisions", {
            count: view.decisions.length,
          })}
        >
          {decisions.map((decision, index) => <p key={index}>{decision}</p>)}
          {view.decisions.length > DECISIONS_SHOWN && !allDecisions
            ? (
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className={BUTTON}
                  onClick={() => setAllDecisions(true)}
                >
                  {t("tasks.run.handover.showAll", {
                    count: view.decisions.length,
                  })}
                </Button>
              </div>
            )
            : null}
        </Row>
      )}
      <Documents refs={view.documents} />
      <Row title={t("tasks.run.handover.code")}>
        {view.hasPatch
          ? t("tasks.run.handover.codeWithPatch", { sha: view.commitShort })
          : t("tasks.run.handover.codeCommit", { sha: view.commitShort })}
      </Row>
      {view.checks.length === 0 ? null : (
        <Row
          title={t("tasks.run.handover.checks", {
            count: view.checks.length,
          })}
        >
          {view.checks.map((check, index) => (
            <div
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
              key={index}
            >
              <code className="min-w-0 font-mono text-xs break-all">
                {check.command}
              </code>
              <Badge
                variant={check.result === "failed"
                  ? "destructive"
                  : check.result === "passed"
                  ? "outline"
                  : "secondary"}
                className={check.result === "passed" ? PASSED_BADGE : undefined}
              >
                {t(`tasks.run.handover.check.${check.result}` as never)}
              </Badge>
              {check.evidenceVersionId === null ? null : (
                <PanelLink
                  item={{ kind: "file", id: check.evidenceVersionId }}
                  href={`/files/versions/${check.evidenceVersionId}`}
                  className={SENTENCE_LINK}
                  fallback="new-tab"
                >
                  {t("tasks.run.handover.checkEvidence")}
                </PanelLink>
              )}
            </div>
          ))}
        </Row>
      )}
      <Row title={t("tasks.run.handover.outside")}>
        {view.unconfirmedEffects === 0
          ? t("tasks.run.handover.outsideNone")
          : (
            <>
              <div>
                <Badge variant="outline" className={WARNING_BADGE}>
                  {t("tasks.run.handover.outsideUnconfirmed", {
                    count: view.unconfirmedEffects,
                  })}
                </Badge>
              </div>
              {reasonIsOutside
                ? null
                : <p>{t("tasks.run.handover.outsideUnconfirmedBody")}</p>}
            </>
          )}
      </Row>
    </dl>
  );
}

function Documents(
  { refs }: { readonly refs: ManifestView["documents"] },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t } = useI18n();
  const offline = useOffline();
  const files = useQueries({
    queries: refs.map((ref) =>
      storageFileAtVersionQueryOptions(api, scope, ref.versionId)
    ),
  });
  const artifacts = useQueries({
    queries: refs.map((ref, index) => ({
      ...artifactQueryOptions(api, scope, ref.artifactId),
      enabled: files[index]?.isError === true,
    })),
  });
  const versions = useQueries({
    queries: refs.map((ref, index) => ({
      ...artifactVersionAmongQueryOptions(
        api,
        scope,
        ref.artifactId,
        ref.versionId,
      ),
      enabled: files[index]?.isError === true,
    })),
  });
  const known = refs.flatMap((ref, index) => {
    const file = files[index]?.data;
    if (file) {
      return [{
        versionId: ref.versionId,
        name: file.file.path.split("/").pop() ?? file.file.path,
        revision: file.revision,
      }];
    }
    const artifact = artifacts[index]?.data;
    const version = versions[index]?.data;
    return artifact && version
      ? [{
        versionId: ref.versionId,
        name: artifact.name,
        revision: version.revision,
      }]
      : [];
  });
  const noAccess = (error: unknown) => {
    const failure = error as { kind?: string; problem?: { status: number } };
    return failure?.kind === "problem" &&
      (failure.problem?.status === 403 || failure.problem?.status === 404);
  };
  const hidden = refs.filter((_, index) => {
    if (!files[index]?.isError) return false;
    return noAccess(artifacts[index]?.error);
  }).length;
  const gone = refs.filter((_, index) =>
    files[index]?.isError === true &&
    artifacts[index]?.data !== undefined &&
    versions[index]?.isSuccess === true && versions[index]?.data === null
  ).length;
  const unchecked = refs.filter((_, index) => {
    if (!files[index]?.isError) return false;
    const artifactError = artifacts[index]?.error;
    const versionError = versions[index]?.error;
    return (artifactError && !noAccess(artifactError)) ||
      (versionError && !noAccess(versionError));
  }).length;
  return (
    <Row title={t("tasks.run.handover.documents", { count: refs.length })}>
      {refs.length === 0
        ? t("tasks.run.handover.documentsNone")
        : offline && known.length === 0 && files.some((read) => read.isPending)
        ? <OfflineRead />
        : (
          <DocumentList
            documents={known}
            gone={gone}
            hidden={hidden}
            unchecked={unchecked}
          />
        )}
    </Row>
  );
}
