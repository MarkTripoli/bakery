import { useEffect, useRef, useState } from "react";
import type { Translator } from "@bakery/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { WorkerEnrollmentListResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  workerEnrollmentsListQueryOptions,
} from "../api/query.ts";
import { focusAfterPaint } from "../app/focus.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { MACHINES_HOME, WORK_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import {
  type AddAnswers,
  commandInput,
  initialAddAnswers,
  refusesName,
} from "./machine-add.ts";
import {
  MachineArrived,
  MachineStatusLine,
  useMachineArrival,
} from "./machine-arrival.tsx";
import { MachineCommand } from "./MachineCommand.tsx";
import { MachineSettingsFields } from "./MachineSettingsFields.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

type EnrollmentRow = WorkerEnrollmentListResponse["items"][number];

type Issued = Readonly<{
  enrollmentId: string;
  command: string;
  expiresAt: string;
  workerReleaseState?: "published" | "none" | "unchecked";
  workerRelease?: string | null;
}>;

function settingsLine(
  answers: { name: string; slots: number },
  translate: Translator,
): string {
  return [
    answers.name.length > 0 ? answers.name : null,
    translate("machines.add.tasksAtOnce" as never, { count: answers.slots }),
  ].filter((part): part is string => part !== null).join(" · ");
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
  const isAdmin = access.data?.role === "admin";
  const [answers, setAnswers] = useState<AddAnswers>(initialAddAnswers);
  const [showProblems, setShowProblems] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [enrollmentId, setEnrollmentId] = useState<string | null>(
    finishId ?? null,
  );
  const [failed, setFailed] = useState(false);
  const [nameRefused, setNameRefused] = useState(false);
  const [gone, setGone] = useState(false);
  const [failTick, setFailTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const waitingSince = useRef(Date.now());
  const createKey = useRef<string | null>(null);
  const goneTitle = useRef<HTMLHeadingElement>(null);
  const focusNameAfterRestart = useRef(false);
  useEffect(() => {
    if (gone) {
      goneTitle.current?.focus();
    } else if (
      focusNameAfterRestart.current && !finishId && enrollmentId === null
    ) {
      const field = document.getElementById("machine-add-name");
      if (field) {
        field.focus();
        focusNameAfterRestart.current = false;
      }
    }
  }, [gone, finishId, enrollmentId]);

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
  const { status, worker, progress } = arrival;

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
    setNameRefused(false);
    createKey.current ??= crypto.randomUUID();
    const result = await api.workers.enroll({
      organizationId,
      input,
      idempotencyKey: createKey.current,
    });
    setBusy(false);
    if (!result.ok && refusesName(result.error)) {
      createKey.current = null;
      setNameRefused(true);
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
    setChanging(false);
    if (
      !result.ok && result.error.kind === "problem" &&
      result.error.problem.code === "RESOURCE_NOT_FOUND"
    ) {
      setGone(true);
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

  const changeSettings = async () => {
    if (!organizationId || enrollmentId === null || !status.data) return;
    setBusy(true);
    setFailed(false);
    const result = await api.workerEnrollments.cancel({
      organizationId,
      id: enrollmentId,
      version: status.data.version,
      idempotencyKey: crypto.randomUUID(),
    });
    setBusy(false);
    if (!result.ok) {
      setFailed(true);
      setFailTick((tick) => tick + 1);
      return;
    }
    setEnrollmentId(null);
    setIssued(null);
    setChanging(false);
    createKey.current = null;
    await afterCommand();
  };
  const toList = () => void navigate({ to: "/machines" });
  const refuses = useAccessRefusal();
  const frame = (content: React.ReactNode) => (
    <>
      <ShellActiveNavigation id="machines" />
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: WORK_HOME,
              label: translate("shell.navigation.workspace"),
            },
            {
              href: MACHINES_HOME,
              label: translate("shell.navigation.machines"),
            },
            { label: translate("machines.wizard.title" as never) },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="machine-add">
        <UI.PageHeader
          flush
          variant="list"
          title={translate("machines.wizard.title" as never)}
          subtitle={translate("machines.add.lead" as never)}
        />
        {content}
      </UI.SettingsContent>
    </>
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
      <UI.EmptyState
        title={translate("machines.wizard.adminOnly.title" as never)}
        description={translate("machines.empty.adminOnly" as never)}
        action={
          <UI.Button variant="secondary" onClick={toList}>
            {translate("machines.wizard.toList" as never)}
          </UI.Button>
        }
        variant="firstUse"
      />,
    );
  }

  if (gone) {
    return frame(
      <UI.EmptyState
        title={translate("machines.add.gone.title" as never)}
        titleRef={goneTitle}
        description={translate("machines.add.gone.description" as never)}
        action={
          <UI.Button
            variant="primary"
            onClick={() => {
              focusNameAfterRestart.current = true;
              setGone(false);
              setAnswers(initialAddAnswers);
              setIssued(null);
              setEnrollmentId(null);
              setShowProblems(false);
              createKey.current = null;
              void navigate({
                to: "/machines/new",
                search: { finish: undefined },
              });
            }}
          >
            {translate("machines.add.gone.startAgain" as never)}
          </UI.Button>
        }
      />,
    );
  }

  const chosen = finishId ? finishRow : input;
  const settingsFacts = chosen
    ? { name: chosen.name ?? "", slots: chosen.slots }
    : null;
  const machineName = worker.data?.name ?? settingsFacts?.name ?? "";
  const hasCommand = issued !== null && progress !== null &&
    (progress.kind === "waiting");
  const showForm = enrollmentId === null && !finishId;
  const makeFailed = failed && showForm;
  const connected = progress?.kind === "checking" ||
    progress?.kind === "ready" || progress?.kind === "attention";

  if (progress?.kind === "ready" || progress?.kind === "attention") {
    return frame(
      <MachineArrived
        arrival={arrival}
        name={machineName}
        translate={translate}
        onAnother={() => {
          setAnswers(initialAddAnswers);
          setIssued(null);
          setEnrollmentId(null);
          setShowProblems(false);
          void navigate({
            to: "/machines/new",
            search: { finish: undefined },
          });
        }}
      />,
    );
  }

  const step2Body = (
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
      {hasCommand && issued.workerReleaseState === "none"
        ? (
          <UI.AlertBanner tone="warning" role="status">
            {translate("machines.add.release.none" as never)}
          </UI.AlertBanner>
        )
        : null}
      {hasCommand
        ? (
          <MachineCommand
            command={issued.command}
            expiresAt={issued.expiresAt}
            now={now}
            translate={translate}
          />
        )
        : null}
      {hasCommand && issued.workerRelease
        ? (
          <UI.Text variant="muted">
            {translate("machines.add.release.published" as never, {
              version: issued.workerRelease,
            })}
          </UI.Text>
        )
        : null}
      {issued === null && progress?.kind === "waiting"
        ? (
          <UI.Text variant="muted">
            {translate("machines.add.shownOnce" as never)}
          </UI.Text>
        )
        : null}
      {progress?.kind === "expired" || progress?.kind === "canceled" ||
          (issued === null && progress?.kind === "waiting")
        ? (
          <UI.Stack gap="compact">
            {progress?.kind === "expired"
              ? (
                <UI.AlertBanner tone="warning" role="status">
                  {translate("machines.add.expired" as never)}
                </UI.AlertBanner>
              )
              : null}
            <UI.Inline gap="compact">
              <UI.Button
                variant="primary"
                disabled={busy || !status.data}
                onClick={() => void getNewCommand()}
              >
                {translate("machines.add.new" as never)}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        )
        : null}
      {failed
        ? (
          <UI.Stack gap="compact">
            <UI.AlertBanner tone="error" role="alert">
              {translate("machines.add.failed" as never)}
            </UI.AlertBanner>
            <UI.Inline gap="compact">
              <UI.Button
                key={`make-${failTick}`}
                variant="primary"
                autoFocus
                disabled={busy}
                onClick={() => void (showForm ? getCommand() : getNewCommand())}
              >
                {translate("machines.retry" as never)}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        )
        : null}
      {progress !== null && progress.kind !== "expired"
        ? <MachineStatusLine progress={progress} translate={translate} />
        : null}
    </UI.Stack>
  );

  return frame(
    <UI.Stack gap="standard">
      <UI.StepList label={translate("machines.add.stepsLabel" as never)}>
        <UI.StepItem
          status={showForm && !makeFailed ? "running" : "done"}
          statusLabel={translate(
            (showForm && !makeFailed
              ? "machines.add.status.now"
              : "machines.add.status.done") as never,
          )}
          title={translate("machines.add.step1" as never)}
          summary={(showForm && !makeFailed) || settingsFacts === null
            ? undefined
            : settingsLine(settingsFacts, translate)}
          action={makeFailed || (!showForm && hasCommand && !changing)
            ? (
              <UI.Button
                variant="text"
                onClick={() =>
                  makeFailed ? setFailed(false) : setChanging(true)}
              >
                {translate("machines.add.change" as never)}
              </UI.Button>
            )
            : undefined}
        >
          {showForm && !makeFailed
            ? (
              <UI.Stack gap="standard">
                <MachineSettingsFields
                  answers={answers}
                  nameRefused={nameRefused}
                  onChange={(next) => {
                    if (next.name !== answers.name) setNameRefused(false);
                    setAnswers(next);
                  }}
                  showProblems={showProblems}
                  translate={translate}
                />
                <UI.Inline gap="compact">
                  <UI.Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => void getCommand()}
                  >
                    {translate("machines.add.get" as never)}
                  </UI.Button>
                  <UI.Button variant="secondary" onClick={toList}>
                    {translate("machines.wizard.cancel" as never)}
                  </UI.Button>
                </UI.Inline>
              </UI.Stack>
            )
            : changing
            ? (
              <UI.InlineNotice tone="warning" data-testid="machine-add-change">
                <UI.Stack gap="compact">
                  <UI.Text>
                    {translate("machines.add.changeWarning" as never)}
                  </UI.Text>
                  <UI.Inline gap="compact">
                    <UI.Button
                      variant="secondary"
                      onClick={() => setChanging(false)}
                    >
                      {translate("machines.add.keep" as never)}
                    </UI.Button>
                    <UI.Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => void changeSettings()}
                    >
                      {translate("machines.add.change" as never)}
                    </UI.Button>
                  </UI.Inline>
                </UI.Stack>
              </UI.InlineNotice>
            )
            : null}
        </UI.StepItem>
        <UI.StepItem
          status={connected
            ? "done"
            : showForm && !makeFailed
            ? "upcoming"
            : "running"}
          statusLabel={translate(
            (connected
              ? "machines.add.status.done"
              : showForm && !makeFailed
              ? "machines.add.status.next"
              : "machines.add.status.now") as never,
          )}
          title={translate("machines.add.step2" as never)}
          summary={(showForm && !makeFailed) || changing || hasCommand
            ? undefined
            : step2Body}
        >
          {showForm || changing || !hasCommand ? null : step2Body}
        </UI.StepItem>
      </UI.StepList>
      {connected
        ? null
        : (
          <UI.Text variant="muted" data-testid="machine-add-other">
            {translate("machines.add.enterCodePrefix" as never)}{" "}
            <UI.Link variant="sentence" href="/machines/link">
              {translate("machines.add.enterCode" as never)}
            </UI.Link>. {translate("machines.add.byHandPrefix" as never)}{" "}
            <UI.Link
              variant="sentence"
              href="/machines/new/by-hand"
            >
              {translate("machines.add.byHand" as never)}
            </UI.Link>.
          </UI.Text>
        )}
    </UI.Stack>,
  );
}
