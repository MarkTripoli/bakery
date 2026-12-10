import { useEffect, useRef, useState } from "react";
import type { Translator } from "@bakery/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { WorkerEnrollmentListResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  organizationQueryOptions,
  workerEnrollmentsListQueryOptions,
} from "../api/query.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import {
  type AddAnswers,
  commandInput,
  initialAddAnswers,
  nameRefusal as refusalOf,
} from "./machine-add.ts";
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
import { type CommandRelease } from "./MachineCommand.tsx";
import { MachineSettingsFields } from "./MachineSettingsFields.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

type EnrollmentRow = WorkerEnrollmentListResponse["items"][number];

type Issued =
  & CommandRelease
  & Readonly<{
    enrollmentId: string;
    command: string;
    expiresAt: string;
  }>;

function settingsLine(
  answers: { name: string; slots: number },
  translate: Translator,
): string {
  return [
    answers.name.length > 0
      ? answers.name
      : translate("machines.add.settings.noName" as never),
    translate("machines.add.tasksAtOnce" as never, { count: answers.slots }),
  ].join(" · ");
}

export function MachineAddPage({ finishId }: { finishId?: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const organizationId = scope.organizationId;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const organization = useQuery(organizationQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const [answers, setAnswers] = useState<AddAnswers>(initialAddAnswers);
  const [showProblems, setShowProblems] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [enrollmentId, setEnrollmentId] = useState<string | null>(
    finishId ?? null,
  );
  const [failed, setFailed] = useState(false);
  const [nameRefusal, setNameRefusal] = useState<string | undefined>();
  const [gone, setGone] = useState(false);
  const [failTick, setFailTick] = useState(0);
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

  const input = commandInput(answers);
  const issue = (next: Issued) => {
    setIssued(next);
    setEnrollmentId(next.enrollmentId);
    waitingSince.current = Date.now();
    setNow(Date.now());
  };
  const afterCommand = async () => {
    await queryClient.invalidateQueries({ queryKey: listOptions.queryKey });
  };
  const getCommand = async () => {
    if (!organizationId) return;
    if (input === null) {
      setShowProblems(true);
      return;
    }
    setBusy(true);
    setFailed(false);
    setNameRefusal(undefined);
    createKey.current ??= crypto.randomUUID();
    const result = await api.workers.enroll({
      organizationId,
      input,
      idempotencyKey: createKey.current,
    });
    setBusy(false);
    const refusedName = result.ok ? null : refusalOf(result.error);
    if (refusedName !== null) {
      createKey.current = null;
      setNameRefusal(refusedName);
      focusAfterPaint(() => document.getElementById("machine-add-name"));
      return;
    }
    if (!result.ok) {
      setFailed(true);
      setFailTick((tick) => tick + 1);
      return;
    }
    createKey.current = null;
    issue({
      enrollmentId: result.data.enrollmentId,
      command: result.data.command,
      expiresAt: result.data.expiresAt,
      workerReleaseState: result.data.workerReleaseState,
      workerRelease: result.data.workerRelease,
    });
    await afterCommand();
  };
  const getNewCommand = async () => {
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
    if (
      !result.ok && result.error.kind === "problem" &&
      result.error.problem.code === "RESOURCE_NOT_FOUND"
    ) {
      setGone(true);
      focusAfterPaint(() => document.getElementById("machine-add-gone-back"));
      return;
    }
    if (!result.ok) {
      setFailed(true);
      setFailTick((tick) => tick + 1);
      return;
    }
    issue({
      enrollmentId: result.data.enrollmentId,
      command: result.data.command,
      expiresAt: result.data.expiresAt,
      workerReleaseState: result.data.workerReleaseState,
      workerRelease: result.data.workerRelease,
    });
    await afterCommand();
  };

  const toList = () => void navigate({ to: "/machines" });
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
    void navigate({
      to: "/machines/$machineId",
      params: { machineId: hostId },
      search,
    });
  };
  const refuses = useAccessRefusal();
  const organizationName = organization.data?.name ??
    translate("machines.link.yourOrganization" as never);
  const title = translate("machines.wizard.title" as never);
  const frame = (content: React.ReactNode) => (
    <AddFrame
      testId="machine-add"
      title={title}
      subtitle={translate("machines.add.lead" as never, {
        organization: organizationName,
      })}
    >
      {content}
    </AddFrame>
  );
  if (access.isPending) {
    return frame(
      <LoadingArea page>
        <UI.Text aria-busy="true" variant="muted" role="status">
          {translate("machines.loading" as never)}
        </UI.Text>
      </LoadingArea>,
    );
  }
  if (access.isError && refuses(access.error)) {
    return frame(<NoAccess page={translate("machines.title" as never)} />);
  }
  if (access.isError) {
    return frame(
      <LoadFailed
        error={access.error}
        title={translate("machines.error.title" as never)}
        description={translate("machines.error.description" as never)}
        action={
          <UI.Button
            variant="secondary"
            onClick={() => void access.refetch()}
          >
            {translate("machines.retry" as never)}
          </UI.Button>
        }
      />,
    );
  }
  if (!isAdmin) {
    return frame(
      <UI.Panel>
        <UI.AlertBanner tone="information" role="status">
          {translate("machines.add.notAdmin" as never)}
        </UI.AlertBanner>
        <UI.Inline gap="compact">
          <UI.Button variant="secondary" onClick={toList}>
            {translate("machines.add.back" as never)}
          </UI.Button>
        </UI.Inline>
      </UI.Panel>,
    );
  }
  if (gone) {
    return frame(
      <UI.Panel>
        <UI.AlertBanner tone="warning" role="status">
          {translate("machines.add.gone" as never)}
        </UI.AlertBanner>
        <UI.Inline gap="compact">
          <UI.Button
            id="machine-add-gone-back"
            variant="secondary"
            onClick={toList}
          >
            {translate("machines.add.back" as never)}
          </UI.Button>
        </UI.Inline>
      </UI.Panel>,
    );
  }

  const chosen = finishId ? finishRow : input;
  const settingsFacts = chosen
    ? { name: chosen.name ?? "", slots: chosen.slots }
    : null;
  const machineName = worker.data?.name ?? settingsFacts?.name ?? "";
  const hasCommand = issued !== null && progress?.kind === "waiting";
  const showForm = enrollmentId === null && !finishId;
  const connected = progress?.kind === "checking" ||
    progress?.kind === "ready" || progress?.kind === "attention";
  const checks = addChecks({
    progress,
    agents: arrival.agents,
    agentsUnreadable: arrival.agentsUnreadable,
  });
  const needsNewCommand = progress?.kind === "expired" ||
    progress?.kind === "canceled" ||
    (issued === null && progress?.kind === "waiting");

  const settingsPhase: StepPhase = showForm ? "current" : "done";
  const commandPhase: StepPhase = showForm
    ? "upcoming"
    : connected
    ? "done"
    : "current";
  const commandOpen = !connected || hasCommand || needsNewCommand || failed;
  const commandBody = (
    <UI.Stack gap="standard">
      {status.isError && status.data === undefined && !failed
        ? (
          <UI.Stack gap="compact">
            <UI.AlertBanner tone="error" role="alert">
              {translate("machines.add.readFailed" as never)}
            </UI.AlertBanner>
            <UI.Inline gap="compact">
              <UI.Button
                key={`read-${status.errorUpdateCount}`}
                variant="primary"
                autoFocus
                disabled={status.isFetching}
                onClick={() => void status.refetch()}
              >
                {translate("machines.retry" as never)}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        )
        : null}
      {hasCommand
        ? (
          <>
            {issued.workerReleaseState === "none"
              ? (
                <UI.AlertBanner tone="warning" role="status">
                  {translate("machines.add.release.none" as never)}
                </UI.AlertBanner>
              )
              : null}
            <CopyBox
              code={issued.command}
              label={translate("machines.add.commandLabel" as never)}
              copyLabel={translate("machines.add.copy.command" as never)}
              translate={translate}
            />
            <UI.Text variant="muted">
              {translate("machines.add.shownOnceNow" as never)}
            </UI.Text>
            {progress.kind === "waiting" && progress.stillWaiting
              ? (
                <UI.AlertBanner tone="information" role="status">
                  {translate("machines.add.stillListening" as never, {
                    host: globalThis.location?.host ?? "",
                  })}
                </UI.AlertBanner>
              )
              : null}
          </>
        )
        : null}
      {needsNewCommand
        ? (
          <UI.Stack gap="compact">
            <UI.AlertBanner tone="warning" role="status">
              {translate(
                (progress?.kind === "expired"
                  ? "machines.add.expired"
                  : progress?.kind === "canceled"
                  ? "machines.add.line.canceled"
                  : "machines.add.lost") as never,
              )}
            </UI.AlertBanner>
            {failed
              ? (
                <UI.AlertBanner tone="error" role="alert">
                  {translate("machines.add.failed" as never)}
                </UI.AlertBanner>
              )
              : null}
            <UI.Inline gap="compact">
              <UI.Button
                key={`new-${failTick}`}
                variant="primary"
                autoFocus={failed}
                disabled={busy || !status.data}
                onClick={() => void getNewCommand()}
              >
                {translate("machines.add.new" as never)}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        )
        : null}
      {connected
        ? null
        : (
          <UI.Stack gap="compact" data-testid="machine-add-other">
            <UI.Link variant="quiet" href="/machines/link">
              {translate("machines.add.linkLink" as never)}
            </UI.Link>
            <UI.Link variant="quiet" href="/machines/new/by-hand">
              {translate("machines.add.byHandLink" as never)}
            </UI.Link>
          </UI.Stack>
        )}
    </UI.Stack>
  );

  return frame(
    <UI.Stack gap="standard">
      <UI.Panel padding="flush">
        <UI.StepList label={translate("machines.add.stepsLabel" as never)}>
          <UI.StepItem
            number={1}
            status="upcoming"
            statusLabel={stepStatusLabel(translate, 1, settingsPhase)}
            title={translate("machines.add.settings.title" as never)}
            summary={showForm || settingsFacts === null
              ? undefined
              : settingsLine(settingsFacts, translate)}
          >
            {showForm
              ? (
                <UI.Stack gap="standard">
                  <MachineSettingsFields
                    answers={answers}
                    nameRefusal={nameRefusal}
                    onChange={(next) => {
                      if (next.name !== answers.name) setNameRefusal(undefined);
                      setAnswers(next);
                    }}
                    showProblems={showProblems}
                    translate={translate}
                  />
                  <UI.Inline gap="compact">
                    <UI.Button
                      key={`show-${failTick}`}
                      variant="primary"
                      autoFocus={failed}
                      disabled={busy}
                      onClick={() => void getCommand()}
                    >
                      {translate("machines.add.show" as never)}
                    </UI.Button>
                  </UI.Inline>
                  {failed
                    ? (
                      <UI.AlertBanner tone="error" role="alert">
                        {translate("machines.add.failed" as never)}
                      </UI.AlertBanner>
                    )
                    : null}
                </UI.Stack>
              )
              : null}
          </UI.StepItem>
          <UI.StepItem
            number={2}
            status="upcoming"
            statusLabel={stepStatusLabel(translate, 2, commandPhase)}
            title={translate("machines.add.step2" as never)}
          >
            {commandOpen ? commandBody : null}
          </UI.StepItem>
          <UI.StepItem
            number={3}
            status="upcoming"
            statusLabel={stepStatusLabel(translate, 3, checksPhase(progress))}
            title={translate("machines.add.step3" as never)}
          >
            <AddChecks
              checks={checks}
              onSignIn={(agent) => openMachine({ signIn: agent })}
              translate={translate}
            />
          </UI.StepItem>
        </UI.StepList>
      </UI.Panel>
      <AddFooter
        expiresAt={issued?.expiresAt ?? status.data?.expiresAt ?? null}
        name={machineName}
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
    </UI.Stack>,
  );
}
