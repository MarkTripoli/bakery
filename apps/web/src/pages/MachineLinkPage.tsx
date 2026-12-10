import { type ReactNode, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import type { ApiFailure, WorkerLinkRequestResponse } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  organizationPeopleQueryOptions,
  organizationQueryOptions,
  workerQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { timeAgo } from "./batches/batch-display.ts";
import {
  type AddAnswers,
  commandInput,
  initialAddAnswers,
} from "./machine-add.ts";
import { useMachineArrival } from "./machine-arrival.tsx";
import {
  addChecks,
  canFinish,
  checksPhase,
  type StepPhase,
} from "./machine-add-checks.ts";
import {
  AddChecks,
  AddFooter,
  AddFrame,
  stepStatusLabel,
} from "./MachineAddParts.tsx";
import { MachineSettingsFields } from "./MachineSettingsFields.tsx";
import {
  LoadFailed,
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

type LinkRequest = WorkerLinkRequestResponse;
type Refusal = "codeRequired" | "unknownCode" | "tooMany" | "findFailed";

function findRefusal(error: ApiFailure): Refusal {
  if (error.kind !== "problem") return "findFailed";
  if (error.problem.code === "RESOURCE_NOT_FOUND") return "unknownCode";
  if (error.problem.code === "RATE_LIMITED") return "tooMany";
  return "findFailed";
}

function alreadyDecided(error: ApiFailure): boolean {
  return error.kind === "problem" &&
    (error.problem.code === "STATE_CONFLICT" ||
      error.problem.code === "RESOURCE_NOT_FOUND");
}

function displayCode(typed: string): string {
  const letters = typed.replace(/[^a-z0-9]/gi, "").toUpperCase();
  return letters.length === 8
    ? `${letters.slice(0, 4)}-${letters.slice(4)}`
    : typed.trim().toUpperCase();
}

function minutesLeft(expiresAt: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 60_000));
}

export function MachineLinkPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale } = useI18n();
  useRestoreOrganizationScope();
  const offline = useOffline();
  const organizationId = scope.organizationId;
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const organization = useQuery(organizationQueryOptions(api, scope));
  const [code, setCode] = useState("");
  const [found, setFound] = useState<LinkRequest | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [answers, setAnswers] = useState<AddAnswers>(initialAddAnswers);
  const [showProblems, setShowProblems] = useState(false);
  const [approved, setApproved] = useState<LinkRequest | null>(null);
  const [failed, setFailed] = useState<"approve" | "decline" | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const approvedAt = useRef(Date.now());
  const attempt = useRef<{ signature: string; key: string } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const arrival = useMachineArrival(
    approved?.enrollmentId ?? null,
    now,
    approvedAt.current,
  );
  const decidedElsewhere = found?.state === "approved";
  const people = useQuery({
    ...organizationPeopleQueryOptions(api, scope),
    enabled: Boolean(organizationId) && decidedElsewhere,
  });
  const joined = useQuery({
    ...workerQueryOptions(api, scope, found?.workerHostId ?? ""),
    enabled: Boolean(organizationId) && decidedElsewhere &&
      Boolean(found?.workerHostId),
  });

  const organizationName = organization.data?.name ??
    translate("machines.link.yourOrganization" as never);
  const say = (key: string, values?: Record<string, string | number>) =>
    translate(`machines.link.${key}` as never, values as never);
  const shownCode = found?.userCode ?? displayCode(code);
  const toList = () => void navigate({ to: "/machines" });
  const reset = () => {
    setCode("");
    setFound(null);
    setApproved(null);
    setRefusal(null);
    setFailed(null);
    setShowProblems(false);
    setAnswers(initialAddAnswers);
    attempt.current = null;
  };

  const look = async (userCode: string) => {
    if (!organizationId) return;
    setBusy(true);
    setRefusal(null);
    setFailed(null);
    const result = await api.workerLinkRequests.find({
      organizationId,
      userCode,
    });
    setBusy(false);
    if (!result.ok) {
      setFound(null);
      setRefusal(findRefusal(result.error));
      return;
    }
    setNow(Date.now());
    setFound(result.data);
    setAnswers({ ...initialAddAnswers, name: result.data.hostname });
    setShowProblems(false);
  };
  const find = () => {
    if (code.trim() === "") {
      setRefusal("codeRequired");
      return;
    }
    void look(code.trim());
  };
  const keyFor = (signature: string): string => {
    if (attempt.current?.signature !== signature) {
      attempt.current = { signature, key: crypto.randomUUID() };
    }
    return attempt.current.key;
  };
  const decide = async (decision: "approve" | "decline") => {
    if (!organizationId || found === null) return;
    const input = decision === "approve" ? commandInput(answers) : null;
    if (decision === "approve" && input === null) {
      setShowProblems(true);
      return;
    }
    setBusy(true);
    setFailed(null);
    const target = {
      organizationId,
      id: found.id,
      idempotencyKey: keyFor(JSON.stringify([found.id, decision, input])),
    };
    const result = input === null
      ? await api.workerLinkRequests.decline(target)
      : await api.workerLinkRequests.approve({ ...target, input });
    setBusy(false);
    if (!result.ok) {
      if (alreadyDecided(result.error)) {
        await look(code.trim());
        return;
      }
      setFailed(decision);
      return;
    }
    if (decision === "approve") {
      approvedAt.current = Date.now();
      setApproved(result.data);
      return;
    }
    setFound(result.data);
  };

  const frame = (lead: string | null, content: ReactNode) => (
    <AddFrame
      testId="machine-link"
      title={say("title")}
      {...(lead === null ? {} : { subtitle: lead })}
    >
      {content}
    </AddFrame>
  );
  const backButton = (variant: "primary" | "secondary") => (
    <UI.Button variant={variant} onClick={toList}>
      {translate("machines.add.back" as never)}
    </UI.Button>
  );
  const openMachine = (
    machineId: string | null,
    search: { signIn?: "claude" | "codex" | "pi" } = {},
  ) => {
    if (machineId === null) return;
    void navigate({
      to: "/machines/$machineId",
      params: { machineId },
      search,
    });
  };

  if (access.isPending) {
    return frame(
      null,
      <LoadingArea page>
        <UI.Text aria-busy="true" variant="muted" role="status">
          {translate("machines.loading" as never)}
        </UI.Text>
      </LoadingArea>,
    );
  }
  if (access.isError) {
    return frame(
      null,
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
      say("lead"),
      <UI.Panel>
        <UI.AlertBanner tone="information" role="status">
          {say("adminOnlyTitle")} {say("adminOnly")}
        </UI.AlertBanner>
        <UI.Inline gap="compact">
          <UI.Button
            variant="secondary"
            onClick={() => {
              void navigator.clipboard.writeText(
                `${globalThis.location.origin}/machines/link`,
              ).then(() => setCopied(true), () => setCopied(false));
            }}
          >
            {copied
              ? translate("machines.wizard.copied" as never)
              : say("copyAddress")}
          </UI.Button>
          {backButton("secondary")}
        </UI.Inline>
      </UI.Panel>,
    );
  }

  const { progress } = arrival;
  const expired = found !== null &&
    (found.state === "expired" ||
      (found.state === "pending" && Date.parse(found.expiresAt) <= now));
  const codeShown = found !== null && !expired;
  const checkRows = addChecks({
    progress,
    agents: arrival.agents,
    agentsUnreadable: arrival.agentsUnreadable,
  });
  const checksList = (
    <AddChecks
      checks={checkRows}
      onSignIn={(agent) => openMachine(arrival.hostId, { signIn: agent })}
      translate={translate}
    />
  );
  const steps = (
    parts: {
      codeBody: ReactNode;
      approveBody: ReactNode;
      approveSummary?: string;
      phases: readonly [StepPhase, StepPhase, StepPhase];
    },
  ) => (
    <UI.Panel padding="flush">
      <UI.StepList label={say("title")}>
        <UI.StepItem
          number={1}
          status="upcoming"
          statusLabel={stepStatusLabel(translate, 1, parts.phases[0])}
          title={say("step.code")}
          summary={codeShown ? shownCode : undefined}
        >
          {parts.codeBody}
        </UI.StepItem>
        <UI.StepItem
          number={2}
          status="upcoming"
          statusLabel={stepStatusLabel(translate, 2, parts.phases[1])}
          title={say("step.approve")}
          summary={parts.approveSummary}
        >
          {parts.approveBody}
        </UI.StepItem>
        <UI.StepItem
          number={3}
          status="upcoming"
          statusLabel={stepStatusLabel(translate, 3, parts.phases[2])}
          title={translate("machines.add.step3" as never)}
        >
          {checksList}
        </UI.StepItem>
      </UI.StepList>
    </UI.Panel>
  );

  if (approved !== null) {
    const machineName = arrival.worker.data?.name ??
      (answers.name || approved.hostname);
    const stopped = progress?.kind === "expired" ||
      progress?.kind === "canceled";
    const followFailed = arrival.status.isError &&
      arrival.status.data === undefined;
    const connected = progress?.kind === "checking" || canFinish(progress);
    const approvedSummary = `${machineName} · ${
      translate("machines.add.tasksAtOnce" as never, {
        count: Number(answers.slots),
      })
    }`;
    return frame(
      say("foundLead", { organization: organizationName }),
      <UI.Stack gap="standard">
        {stopped || followFailed
          ? (
            <UI.Panel>
              <UI.AlertBanner
                tone={stopped ? "warning" : "error"}
                role={stopped ? "status" : "alert"}
              >
                {say(stopped ? "ranOut" : "followFailed")}
              </UI.AlertBanner>
              <UI.Inline gap="compact">
                {stopped
                  ? (
                    <UI.Button variant="primary" onClick={reset}>
                      {say("newCode")}
                    </UI.Button>
                  )
                  : (
                    <UI.Button
                      variant="primary"
                      disabled={arrival.status.isFetching}
                      onClick={() => void arrival.status.refetch()}
                    >
                      {translate("machines.retry" as never)}
                    </UI.Button>
                  )}
                {backButton("secondary")}
              </UI.Inline>
            </UI.Panel>
          )
          : offline && progress === null
          ? <OfflineRead />
          : (
            <>
              {steps({
                codeBody: null,
                approveBody: null,
                approveSummary: approvedSummary,
                phases: ["done", "done", checksPhase(progress)],
              })}
              <AddFooter
                expiresAt={null}
                name={machineName}
                now={now}
                progress={progress}
                checks={checkRows}
                openHref={arrival.hostId === null
                  ? null
                  : `/machines/${arrival.hostId}`}
                started
                translate={translate}
                doneEnabled={canFinish(progress) && arrival.hostId !== null}
                onDone={() => openMachine(arrival.hostId)}
                onCancel={connected ? null : toList}
              />
            </>
          )}
      </UI.Stack>,
    );
  }

  const system = found === null
    ? ""
    : `${
      found.os === null
        ? say("unknownSystem")
        : translate(`machines.os.${found.os}` as never)
    } ${found.architecture === "x64" ? "x86_64" : found.architecture}`;

  const codeBody = codeShown ? null : (
    <UI.Stack gap="standard">
      {expired
        ? (
          <UI.AlertBanner tone="warning" role="status">
            {say("expired", { code: shownCode })}
          </UI.AlertBanner>
        )
        : null}
      {refusal === "tooMany" || refusal === "findFailed"
        ? (
          <UI.AlertBanner tone="error" role="alert">
            {say(refusal)}
          </UI.AlertBanner>
        )
        : null}
      <UI.Field
        label={say("code")}
        htmlFor="machine-link-code"
        hint={say("codeHint")}
        error={refusal === "codeRequired" || refusal === "unknownCode"
          ? say(refusal)
          : undefined}
        required
      >
        <UI.TextInput
          id="machine-link-code"
          name="code"
          type="text"
          autoComplete="off"
          invalid={refusal === "codeRequired" || refusal === "unknownCode"}
          value={code}
          onChange={setCode}
          onKeyDown={(event) => {
            if (event.key === "Enter") find();
          }}
        />
      </UI.Field>
      <UI.Inline gap="compact">
        <UI.Button variant="primary" disabled={busy} onClick={find}>
          {say("find")}
        </UI.Button>
        {backButton("secondary")}
      </UI.Inline>
    </UI.Stack>
  );

  if (found === null || expired) {
    return frame(
      say("lead"),
      steps({
        codeBody,
        approveBody: null,
        phases: ["current", "upcoming", "upcoming"],
      }),
    );
  }

  if (found.state === "declined") {
    return frame(
      say("foundLead", { organization: organizationName }),
      steps({
        codeBody: null,
        approveBody: (
          <UI.Stack gap="standard">
            <UI.AlertBanner tone="information" role="status">
              {say("declined")}
            </UI.AlertBanner>
            <UI.Inline gap="compact">{backButton("primary")}</UI.Inline>
          </UI.Stack>
        ),
        phases: ["done", "done", "upcoming"],
      }),
    );
  }

  if (found.state === "approved") {
    const approver = people.data?.items.find((person) =>
      person.id === found.decidedBy
    )?.displayName;
    const ago = timeAgo(found.decidedAt ?? found.createdAt, now, locale);
    const hostId = found.workerHostId;
    return frame(
      say("foundLead", { organization: organizationName }),
      steps({
        codeBody: null,
        approveBody: (
          <UI.Stack gap="standard">
            <UI.AlertBanner tone="information" role="status">
              {approver === undefined
                ? say("approvedBySomeone", { ago })
                : say("approvedBy", { name: approver, ago })}
            </UI.AlertBanner>
            <UI.Inline gap="compact">
              {hostId === null ? null : (
                <UI.Button
                  variant="primary"
                  onClick={() => openMachine(hostId)}
                >
                  {translate("machines.add.open" as never, {
                    name: joined.data?.name ?? found.hostname,
                  })}
                </UI.Button>
              )}
              {backButton(hostId === null ? "primary" : "secondary")}
            </UI.Inline>
          </UI.Stack>
        ),
        phases: ["done", "done", "upcoming"],
      }),
    );
  }

  return frame(
    say("foundLead", { organization: organizationName }),
    steps({
      codeBody: null,
      approveBody: (
        <UI.Stack gap="standard">
          <UI.Stack gap="compact">
            <UI.Text variant="muted">{say("checkCode")}</UI.Text>
            <UI.SetupKey variant="pairing">
              {shownCode}
            </UI.SetupKey>
            <UI.Stack gap="compact" data-testid="machine-link-says">
              <UI.DetailRow label={say("computer")}>
                {found.hostname}
              </UI.DetailRow>
              <UI.DetailRow label={say("system")}>{system}</UI.DetailRow>
              {found.supported
                ? (
                  <UI.DetailRow label={say("timeLeft")}>
                    {say("minutesLeft", {
                      minutes: minutesLeft(found.expiresAt, now),
                    })}
                  </UI.DetailRow>
                )
                : null}
            </UI.Stack>
          </UI.Stack>
          {found.supported
            ? (
              <>
                <MachineSettingsFields
                  answers={answers}
                  onChange={setAnswers}
                  showProblems={showProblems}
                  translate={translate}
                />
                <UI.Text variant="muted">
                  {say("warning", { organization: organizationName })}
                </UI.Text>
              </>
            )
            : (
              <UI.AlertBanner tone="warning" role="status">
                {say("unsupported", { system })}
              </UI.AlertBanner>
            )}
          {failed === null ? null : (
            <UI.AlertBanner tone="error" role="alert">
              {say(`${failed}Failed`)}
            </UI.AlertBanner>
          )}
          <UI.Inline gap="compact">
            {found.supported
              ? (
                <>
                  <UI.Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => void decide("approve")}
                  >
                    {say("approve")}
                  </UI.Button>
                  <UI.Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void decide("decline")}
                  >
                    {say("decline")}
                  </UI.Button>
                </>
              )
              : (
                <>
                  <UI.Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => void decide("decline")}
                  >
                    {say("decline")}
                  </UI.Button>
                  {backButton("secondary")}
                </>
              )}
          </UI.Inline>
        </UI.Stack>
      ),
      phases: ["done", "current", "upcoming"],
    }),
  );
}
