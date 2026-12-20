import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StepItem, StepList } from "@/components/ui/step-list";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import type { WorkerEnrollmentListResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  workerEnrollmentsListQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { focusAfterPaint } from "../app/focus.ts";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { commandInput } from "./machine-add.ts";
import {
  clearSharedAddAnswers,
  useSharedAddAnswers,
} from "./machine-add-draft.ts";
import {
  addChecks,
  canFinish,
  checksPhase,
  type StepPhase,
} from "./machine-add-checks.ts";
import { useMachineArrival } from "./machine-arrival.tsx";
import {
  AddChecks,
  AddFooter,
  AddFrame,
  CopyBox,
  stepStatusLabel,
} from "./MachineAddParts.tsx";
import { MachineSettingsFields } from "./MachineSettingsFields.tsx";
import { hasSetupSteps } from "./machine-systems.ts";
import {
  isUnprovenWithSteps,
  UnprovenSystemNotice,
} from "./UnprovenSystemNotice.tsx";
import {
  AGENT_WORKSPACE_SETTING,
  installState,
  saveSetupCodeCommand,
  startWorkerCommand,
  WORKER_BWRAP_PROFILE_PATH,
  WORKER_NODE_MAJOR,
  WORKER_NODE_PATH,
  workerEnvironment,
  WORKER_SANDBOX_NOTE_KEYS,
  workerSandboxCommand,
} from "./machine-wizard.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

type EnrollmentRow = WorkerEnrollmentListResponse["items"][number];

type IssuedCode = Readonly<{
  enrollmentId: string;
  code: string;
  expiresAt: string;
}>;

export function MachineWizardPage({ finishId }: { finishId?: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const organizationId = scope.organizationId;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const [answers, setAnswers] = useSharedAddAnswers(organizationId);
  const [showProblems, setShowProblems] = useState(false);
  const [nameMissing, setNameMissing] = useState(false);
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [enrollmentId, setEnrollmentId] = useState<string | null>(
    finishId ?? null,
  );
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const waitingSince = useRef(Date.now());
  const createKey = useRef<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const listOptions = workerEnrollmentsListQueryOptions(api, scope, {
    limit: 100,
  });
  const finishing = useQuery({
    ...listOptions,
    enabled: Boolean(finishId) && isAdmin && listOptions.enabled,
  });
  const finishRow: EnrollmentRow | undefined = finishId
    ? finishing.data?.items.find((row) => row.enrollmentId === finishId)
    : undefined;
  const arrival = useMachineArrival(enrollmentId, now, waitingSince.current);
  const { status, worker, progress, hostId } = arrival;

  const typed = commandInput(answers);
  const settings = finishId
    ? finishRow
      ? {
        name: finishRow.name ?? "",
        slots: finishRow.slots,
        capabilities: Array.isArray(finishRow.capabilities)
          ? finishRow.capabilities.filter((value): value is string =>
            typeof value === "string"
          )
          : [],
      }
      : null
    : typed === null
    ? null
    : {
      name: answers.name.trim(),
      slots: typed.slots,
      capabilities: typed.capabilities,
    };
  const showForm = enrollmentId === null && !finishId;
  const unsupported = Boolean(finishId) && finishRow?.os != null &&
    !hasSetupSteps(finishRow.os);

  const issue = (code: string, id: string, expiresAt: string) => {
    setIssued({ enrollmentId: id, code, expiresAt });
    setEnrollmentId(id);
    waitingSince.current = Date.now();
    setNow(Date.now());
  };
  const afterCommand = () =>
    queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
  const createSettings = async () => {
    if (!organizationId) return;
    if (answers.name.trim().length === 0) {
      setNameMissing(true);
      setShowProblems(true);
      focusAfterPaint(() => document.getElementById("machine-add-name"));
      return;
    }
    if (typed === null) {
      setShowProblems(true);
      return;
    }
    setBusy(true);
    setFailed(false);
    createKey.current ??= crypto.randomUUID();
    const result = await api.workers.enroll({
      organizationId,
      input: { ...typed, name: answers.name.trim() },
      idempotencyKey: createKey.current,
    });
    setBusy(false);
    if (!result.ok) {
      setFailed(true);
      return;
    }
    createKey.current = null;
    issue(
      result.data.enrollmentToken,
      result.data.enrollmentId,
      result.data.expiresAt,
    );
    await afterCommand();
  };
  const newSettings = async () => {
    if (!organizationId || enrollmentId === null || !status.data) return;
    setBusy(true);
    setFailed(false);
    const result = await api.workerEnrollments.replace({
      organizationId,
      id: enrollmentId,
      version: status.data.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    if (!result.ok) {
      setFailed(true);
      return;
    }
    issue(
      result.data.enrollmentToken,
      result.data.enrollmentId,
      result.data.expiresAt,
    );
    await afterCommand();
  };
  const toList = () => {
    clearSharedAddAnswers();
    void navigate({ to: "/machines" });
  };
  const cancel = async () => {
    if (
      organizationId && enrollmentId !== null && status.data &&
      progress?.kind === "waiting"
    ) {
      await api.workerEnrollments.cancel({
        organizationId,
        id: enrollmentId,
        version: status.data.version,
        idempotencyKey: crypto.randomUUID(),
      });
      await afterCommand();
    }
    toList();
  };
  const openMachine = (search: { signIn?: "claude" | "codex" | "pi" }) => {
    if (hostId === null) return;
    clearSharedAddAnswers();
    void navigate({
      to: "/machines/$machineId",
      params: { machineId: hostId },
      search,
    });
  };

  const title = translate("machines.wizard.title" as never);
  const frame = (content: React.ReactNode) => (
    <AddFrame
      testId="machine-wizard"
      title={title}
      subtitle={translate("machines.add.byHandLead" as never)}
    >
      {content}
    </AddFrame>
  );
  if (access.isPending) {
    return frame(
      <LoadingArea page>
        <p
          aria-busy="true"
          className="text-sm text-muted-foreground"
          role="status"
        >
          {translate("machines.loading" as never)}
        </p>
      </LoadingArea>,
    );
  }
  if (access.isError) {
    return frame(
      <LoadFailed
        error={access.error}
        title={translate("machines.error.title" as never)}
        description={translate("machines.error.description" as never)}
        action={
          <Button
            variant="outline"
            onClick={() => void access.refetch()}
          >
            {translate("machines.retry" as never)}
          </Button>
        }
      />,
    );
  }
  if (!isAdmin) {
    return frame(
      <Card className="gap-4 px-4 py-4">
        <ArtifactNotice tone="information">
          {translate("machines.add.notAdmin" as never)}
        </ArtifactNotice>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={toList}>
            {translate("machines.add.back" as never)}
          </Button>
        </div>
      </Card>,
    );
  }

  const state = status.data
    ? installState(status.data, now)
    : issued
    ? installState({ state: "pending", expiresAt: issued.expiresAt }, now)
    : "waiting";
  const connected = progress?.kind === "checking" || canFinish(progress);
  const hasCode = issued !== null && state === "waiting" && settings !== null;
  const needsNewSettings = !connected &&
    (state === "expired" || state === "canceled" ||
      (issued === null && !showForm && state === "waiting"));
  const stepTwoOpen = unsupported || hasCode ||
    (needsNewSettings && !unsupported) || (failed && !showForm);
  const serverUrl = globalThis.location?.origin ?? "";
  const startCommand = startWorkerCommand("linux");
  const checks = addChecks({
    progress,
    agents: arrival.agents,
    agentsUnreadable: arrival.agentsUnreadable,
  });
  const settingsPhase: StepPhase = showForm ? "current" : "done";
  const installPhase: StepPhase = showForm
    ? "upcoming"
    : connected
    ? "done"
    : "current";
  const step = (n: number, phase: StepPhase) =>
    stepStatusLabel(translate, n, phase);

  return frame(
    <div className="flex flex-col gap-4">
      <Card className="gap-0 px-6 py-0">
        <StepList label={title}>
          <StepItem
            number={1}
            status="upcoming"
            statusLabel={step(1, settingsPhase)}
            title={translate("machines.add.settings.title" as never)}
            summary={showForm || settings === null
              ? undefined
              : `${
                settings.name ||
                translate("machines.add.settings.noName" as never)
              } · ${
                translate("machines.add.tasksAtOnce" as never, {
                  count: settings.slots,
                })
              }`}
          >
            {showForm
              ? (
                <div className="flex flex-col gap-4">
                  <MachineSettingsFields
                    answers={answers}
                    nameRefusal={nameMissing && answers.name.trim() === ""
                      ? translate("machines.wizard.nameBlank" as never)
                      : undefined}
                    onChange={(next) => {
                      if (next.name !== answers.name) setNameMissing(false);
                      setAnswers(next);
                    }}
                    showProblems={showProblems}
                    translate={translate}
                  />
                  {failed
                    ? (
                      <ArtifactNotice tone="error">
                        {translate("machines.wizard.install.failed" as never)}
                      </ArtifactNotice>
                    )
                    : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="default"
                      disabled={busy}
                      onClick={() => void createSettings()}
                    >
                      {translate("machines.add.showSteps" as never)}
                    </Button>
                  </div>
                </div>
              )
              : null}
          </StepItem>
          <StepItem
            number={2}
            status="upcoming"
            statusLabel={step(2, installPhase)}
            title={translate("machines.wizard.install.saveCode" as never)}
          >
            {stepTwoOpen
              ? (
                <div className="flex flex-col gap-4">
                  {unsupported
                    ? (
                      <ArtifactNotice tone="information">
                        {translate("machines.wizard.unsupported" as never)}
                      </ArtifactNotice>
                    )
                    : null}
                  {hasCode && finishRow?.os != null &&
                      isUnprovenWithSteps(
                        finishRow.os,
                        finishRow.architecture ?? "",
                      )
                    ? (
                      <UnprovenSystemNotice
                        os={finishRow.os}
                        architecture={finishRow.architecture ?? ""}
                        translate={translate}
                      />
                    )
                    : null}
                  {hasCode
                    ? (
                      <>
                        <CopyBox
                          code={saveSetupCodeCommand()}
                          label={translate(
                            "machines.wizard.install.saveCode" as never,
                          )}
                          copyLabel={translate(
                            "machines.add.copy.save" as never,
                          )}
                          translate={translate}
                        />
                        <p className="text-sm">
                          {translate(
                            "machines.wizard.install.copyCode" as never,
                          )}
                        </p>
                        <CopyBox
                          secret
                          code={issued.code}
                          label={translate(
                            "machines.wizard.install.copyCode" as never,
                          )}
                          copyLabel={translate(
                            "machines.add.copy.code" as never,
                          )}
                          translate={translate}
                        />
                        <p className="text-sm text-muted-foreground">
                          {translate(
                            "machines.wizard.install.saveCodeHint" as never,
                          )}
                        </p>
                      </>
                    )
                    : null}
                  {needsNewSettings && !unsupported
                    ? (
                      <div className="flex flex-col gap-2">
                        <ArtifactNotice tone="warning">
                          {translate(
                            (state === "canceled"
                              ? "machines.wizard.install.canceled"
                              : issued === null
                              ? "machines.wizard.install.lost"
                              : "machines.wizard.install.expired") as never,
                            { name: settings?.name ?? "" },
                          )}
                        </ArtifactNotice>
                        {state === "canceled"
                          ? null
                          : (
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                variant="default"
                                disabled={busy || status.data === undefined}
                                onClick={() => void newSettings()}
                              >
                                {translate(
                                  "machines.wizard.install.newSettings" as never,
                                )}
                              </Button>
                            </div>
                          )}
                      </div>
                    )
                    : null}
                  {failed && !showForm
                    ? (
                      <ArtifactNotice tone="error">
                        {translate("machines.wizard.install.failed" as never)}
                      </ArtifactNotice>
                    )
                    : null}
                </div>
              )
              : null}
          </StepItem>
          <StepItem
            number={3}
            status="upcoming"
            statusLabel={step(3, installPhase)}
            title={translate("machines.wizard.install.settings.linux" as never)}
          >
            {hasCode
              ? (
                <div className="flex flex-col gap-4">
                  <CopyBox
                    code={workerEnvironment({ serverUrl, input: settings })}
                    label={translate(
                      "machines.wizard.install.settings.linux" as never,
                    )}
                    copyLabel={translate("machines.add.copy.settings" as never)}
                    translate={translate}
                  />
                  <p className="text-sm text-muted-foreground">
                    {translate("machines.wizard.install.workspace" as never, {
                      setting: AGENT_WORKSPACE_SETTING,
                    })}
                  </p>
                </div>
              )
              : null}
          </StepItem>
          <StepItem
            number={4}
            status="upcoming"
            statusLabel={step(4, installPhase)}
            title={translate("machines.wizard.install.sandbox")}
          >
            {hasCode
              ? (
                <div className="flex flex-col gap-4">
                  <CopyBox
                    code={workerSandboxCommand()}
                    label={translate(
                      "machines.wizard.install.sandbox",
                    )}
                    copyLabel={translate("machines.add.copy.sandbox")}
                    translate={translate}
                  />
                  <ul
                    className="list-disc pl-5 text-sm text-muted-foreground"
                    data-testid="sandbox-notes"
                  >
                    {WORKER_SANDBOX_NOTE_KEYS.map((key) => (
                      <li key={key}>
                        {translate(key, { path: WORKER_BWRAP_PROFILE_PATH })}
                      </li>
                    ))}
                  </ul>
                  <p className="text-sm text-muted-foreground">
                    {translate("machines.wizard.install.sandboxHint", {
                      version: WORKER_NODE_MAJOR,
                      path: WORKER_NODE_PATH,
                    })}
                  </p>
                </div>
              )
              : null}
          </StepItem>
          <StepItem
            number={5}
            status="upcoming"
            statusLabel={step(5, installPhase)}
            title={translate("machines.wizard.install.start.linux" as never)}
          >
            {hasCode && startCommand
              ? (
                <CopyBox
                  code={startCommand}
                  label={translate(
                    "machines.wizard.install.start.linux" as never,
                  )}
                  copyLabel={translate("machines.add.copy.start" as never)}
                  translate={translate}
                />
              )
              : null}
          </StepItem>
          <StepItem
            number={6}
            status="upcoming"
            statusLabel={step(6, checksPhase(progress))}
            title={translate("machines.add.step3" as never)}
          >
            <AddChecks
              checks={checks}
              onSignIn={(agent) => openMachine({ signIn: agent })}
              translate={translate}
            />
          </StepItem>
        </StepList>
      </Card>
      <AddFooter
        expiresAt={issued?.expiresAt ?? status.data?.expiresAt ?? null}
        name={worker.data?.name ?? settings?.name ?? ""}
        now={now}
        progress={progress}
        checks={checks}
        openHref={hostId === null ? null : `/machines/${hostId}`}
        started={enrollmentId !== null}
        translate={translate}
        doneEnabled={canFinish(progress) && hostId !== null}
        onDone={() => openMachine({})}
        onCancel={connected ? null : () => void cancel()}
      />
    </div>,
  );
}
