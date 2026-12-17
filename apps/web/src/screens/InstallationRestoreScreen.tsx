import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fieldDescription, FormField } from "@/components/form-field";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock } from "@/components/ui/code-block";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { InlineLink } from "@/components/ui/inline-link";
import { Label } from "@/components/ui/label";
import { StepItem, StepList } from "@/components/ui/step-list";
import { ToneBadge } from "@/components/tone-badge";
import { LoadFailedAction } from "@/components/load-failed";
import {
  DataText,
  DetailItem,
  DetailList,
  Notice,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import type {
  InstallationRestore,
  InstallationRestoreStep,
} from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { CopyValueButton } from "../pages/CopyValueButton.tsx";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export const RESTORE_STEPS: readonly {
  readonly id: InstallationRestoreStep;

  readonly onServer: boolean;

  readonly commands: readonly string[];
  readonly doneAt: "intakeEnabledAt" | "dispatchEnabledAt" | "workersEnabledAt";

  readonly doneBy: "intakeEnabledBy" | "dispatchEnabledBy" | "workersEnabledBy";
}[] = [
  {
    id: "intake",
    onServer: false,
    commands: [],
    doneAt: "intakeEnabledAt",
    doneBy: "intakeEnabledBy",
  },
  {
    id: "dispatch",
    onServer: true,
    commands: ["runtime.sh background <sha>", "docker compose up -d inngest"],
    doneAt: "dispatchEnabledAt",
    doneBy: "dispatchEnabledBy",
  },
  {
    id: "workers",
    onServer: true,
    commands: [],
    doneAt: "workersEnabledAt",
    doneBy: "workersEnabledBy",
  },
];

export const RESTORE_RUNBOOK_HREF =
  "https://github.com/MarkTripoli/bakery/blob/main/docs/runbooks/backups.md#after-a-restore";

export type RestoreScreenState =
  | "loading"
  | "ready"
  | "finished"
  | "notHeld"
  | "forbidden"
  | "error";

export type RestoreProblem = {
  readonly step: InstallationRestoreStep;
  readonly kind:
    | "mismatch"
    | "alreadyTaken"
    | "outOfOrder"
    | "notHeld"
    | "failed";
} | null;

export type InstallationRestoreScreenProps = {
  readonly state: RestoreScreenState;
  readonly restore: InstallationRestore | null;

  readonly busyStep: InstallationRestoreStep | null;
  readonly problem: RestoreProblem;
  readonly onTakeStep: (
    step: InstallationRestoreStep,
    confirmation: string,
  ) => void;
  readonly onRetry: () => void;
  readonly onOpenAudit: () => void;
  readonly onOpenMachines: () => void;
};

export function InstallationRestoreScreen(
  props: InstallationRestoreScreenProps,
) {
  const { translate } = useI18n();
  const { state, restore } = props;
  const record = state === "ready" || state === "finished";
  return (
    <PageFrame data-page="installation-restore">
      <PageTitle
        subtitle={translate(
          record
            ? "installation.restore.description"
            : "installation.restore.idle.description",
        )}
        title={translate(
          record ? "installation.restore.title" : "installation.restore.nav",
        )}
      />
      {state === "loading"
        ? (
          <LoadingArea page>
            <Panel>
              <SkeletonRows
                label={translate("installation.restore.loading")}
                rows={3}
              />
            </Panel>
          </LoadingArea>
        )
        : state === "error"
        ? (
          <LoadFailed
            action={
              <LoadFailedAction onClick={props.onRetry}>
                {translate("core.actions.retry")}
              </LoadFailedAction>
            }
            title={translate("installation.restore.error")}
          />
        )
        : state === "forbidden"
        ? (
          <Panel>
            <RestoreEmpty
              body={translate("installation.restore.forbidden.body")}
              title={translate("installation.restore.forbidden.title")}
            />
          </Panel>
        )
        : state === "notHeld" || restore === null
        ? (
          <Panel>
            <RestoreEmpty
              action={
                <Button
                  onClick={props.onOpenAudit}
                  type="button"
                  variant="outline"
                >
                  {translate("installation.restore.notHeld.audit")}
                </Button>
              }
              body={translate("installation.restore.notHeld.body")}
              title={translate("installation.restore.notHeld.title")}
            />
          </Panel>
        )
        : (
          <>
            {state === "finished"
              ? <Finished effectsHeld={restore.effectsHeld} />
              : null}
            <Record finished={state === "finished"} restore={restore} />
            <Steps {...props} restore={restore} />
            {state === "finished"
              ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={props.onOpenAudit}
                    type="button"
                    variant="outline"
                  >
                    {translate("installation.restore.notHeld.audit")}
                  </Button>
                  <Button onClick={props.onOpenMachines} type="button">
                    {translate("installation.restore.finished.openMachines")}
                  </Button>
                </div>
              )
              : null}
          </>
        )}
    </PageFrame>
  );
}

function RestoreEmpty(
  { title, body, action }: {
    readonly title: string;
    readonly body: string;
    readonly action?: ReactNode;
  },
) {
  return (
    <Empty>
      <EmptyHeader>
        <h2 className="m-0 text-lg font-medium tracking-tight">{title}</h2>
        <EmptyDescription>{body}</EmptyDescription>
      </EmptyHeader>
      {action === undefined ? null : <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

function Finished({ effectsHeld }: { readonly effectsHeld: number }) {
  const { translate } = useI18n();
  return (
    <Notice role="status" tone="success">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="m-0 font-medium">
          {translate("installation.restore.finished.title")}
        </p>
        <p className="m-0 text-muted-foreground">
          {translate("installation.restore.finished.body")}
        </p>
        <p className="m-0 font-medium">
          {translate("installation.restore.finished.nextTitle")}
        </p>
        <p className="m-0 text-muted-foreground">
          {translate("installation.restore.finished.next", {
            count: effectsHeld,
          })}
        </p>
      </div>
    </Notice>
  );
}

function BackupName({ name }: { readonly name: string }) {
  const { translate } = useI18n();
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <DataText className="text-sm">{name}</DataText>
      <CopyValueButton
        label={translate("installation.restore.confirm.copy")}
        value={name}
      />
    </span>
  );
}

function Steps(
  props: InstallationRestoreScreenProps & {
    readonly restore: InstallationRestore;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const { restore } = props;
  const when = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(value));
  return (
    <Panel
      data-testid="restore-steps"
      title={translate("installation.restore.steps.label")}
    >
      {props.problem !== null && props.problem.kind !== "mismatch"
        ? (
          <Notice
            role="alert"
            tone={props.problem.kind === "failed" ? "error" : "warning"}
          >
            {translate(`installation.restore.problem.${props.problem.kind}`, {
              number: RESTORE_STEPS.findIndex((other) =>
                other.id === restore.nextStep
              ) + 1,
              title: restore.nextStep === null ? "" : translate(
                `installation.restore.step.${restore.nextStep}.title`,
              ),
            })}
          </Notice>
        )
        : null}
      <StepList label={translate("installation.restore.steps.label")}>
        {RESTORE_STEPS.map((step, index) => {
          const doneAt = restore[step.doneAt];
          const state = doneAt !== null
            ? "done" as const
            : restore.nextStep === step.id
            ? "next" as const
            : "later" as const;
          const problem =
            props.problem !== null && props.problem.step === step.id
              ? props.problem
              : null;
          return (
            <StepItem
              data-restore-state={state}
              data-restore-step={step.id}
              key={step.id}
              number={state === "done" ? undefined : index + 1}
              status={state === "done"
                ? "done"
                : state === "next"
                ? "waiting"
                : "upcoming"}
              statusLabel={translate(
                `installation.restore.step.status.${state}`,
              )}
              summary={state === "done"
                ? (
                  <span>
                    {restore[step.doneBy] === null
                      ? translate("installation.restore.step.done", {
                        when: when(doneAt!),
                      })
                      : translate("installation.restore.step.doneBy", {
                        when: when(doneAt!),
                        name: restore[step.doneBy]!.displayName,
                      })}
                  </span>
                )
                : (
                  <span className="flex flex-col gap-1">
                    <span>
                      {translate(`installation.restore.step.${step.id}.what`)}
                    </span>
                    {state === "later"
                      ? (
                        <span>
                          {translate("installation.restore.step.waits", {
                            number: index,
                          })}
                        </span>
                      )
                      : null}
                  </span>
                )}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {translate(`installation.restore.step.${step.id}.title`)}
                  </span>
                  {state === "next" ? null : (
                    <ToneBadge
                      tone={state === "done" ? "success" : "neutral"}
                    >
                      {translate(
                        state === "done"
                          ? "installation.restore.step.on"
                          : "installation.restore.step.off",
                      )}
                    </ToneBadge>
                  )}
                </span>
              }
            >
              {state === "next"
                ? (
                  <NextStepForm
                    busyStep={props.busyStep}
                    key={step.id}
                    onTakeStep={props.onTakeStep}
                    problem={problem}
                    restore={restore}
                    step={step}
                  />
                )
                : null}
            </StepItem>
          );
        })}
      </StepList>
    </Panel>
  );
}

function NextStepForm(
  { busyStep, onTakeStep, problem, restore, step }: {
    readonly busyStep: InstallationRestoreStep | null;
    readonly onTakeStep: InstallationRestoreScreenProps["onTakeStep"];
    readonly problem: RestoreProblem;
    readonly restore: InstallationRestore;
    readonly step: typeof RESTORE_STEPS[number];
  },
) {
  const { translate } = useI18n();
  const [confirmation, setConfirmation] = useState("");
  const [ticked, setTicked] = useState(false);
  const tickId = useId();
  const busy = busyStep === step.id;
  const ready = confirmation === restore.backupName &&
    (!step.onServer || ticked);
  const confirmId = `restore-confirm-${step.id}`;
  const confirmError = problem?.kind === "mismatch"
    ? translate("installation.restore.problem.mismatch")
    : undefined;
  const confirmHint = translate("installation.restore.confirm.hint");
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {step.onServer
        ? (
          <Notice role="note" tone="information">
            <div className="flex min-w-0 flex-col gap-2">
              <p className="m-0">
                {translate(`installation.restore.step.${step.id}.server`)}
              </p>
              {step.commands.map((command) => (
                <CodeBlock code={command} key={command} variant="command" />
              ))}
              <p className="m-0 text-muted-foreground">
                {translate("installation.restore.server.cannotSee")}
              </p>
              <span>
                <InlineLink href={RESTORE_RUNBOOK_HREF}>
                  {translate("installation.restore.server.runbook")}
                </InlineLink>
              </span>
            </div>
          </Notice>
        )
        : (
          <p className="m-0 text-sm text-muted-foreground">
            {translate(`installation.restore.step.${step.id}.server`)}
          </p>
        )}
      {step.onServer
        ? (
          <div className="flex items-center gap-2">
            <Checkbox
              checked={ticked}
              id={tickId}
              onCheckedChange={(next) => setTicked(next === true)}
            />
            <Label htmlFor={tickId}>
              {translate("installation.restore.server.done")}
            </Label>
          </div>
        )
        : null}
      <p className="m-0 text-sm">
        {translate("installation.restore.confirm.nameLabel")}
      </p>
      <BackupName name={restore.backupName} />
      <div className="w-full">
        <FormField
          error={confirmError}
          hint={confirmHint}
          htmlFor={confirmId}
          label={translate("installation.restore.confirm.label")}
        >
          <Input
            aria-describedby={fieldDescription(
              confirmId,
              confirmError,
              confirmHint,
            )}
            aria-invalid={confirmError === undefined ? undefined : true}
            autoComplete="off"
            disabled={step.onServer && !ticked}
            id={confirmId}
            name="restore-confirmation"
            onChange={(event) => setConfirmation(event.target.value)}
            type="text"
            value={confirmation}
          />
        </FormField>
      </div>
      <div className="flex flex-wrap gap-2">
        <BusyButton
          busy={busy}
          disabled={!ready || busyStep !== null}
          onClick={() => {
            onTakeStep(step.id, confirmation);
          }}
          type="button"
        >
          {translate(`installation.restore.step.${step.id}.button`)}
        </BusyButton>
      </div>
    </div>
  );
}

function Record(
  { finished, restore }: {
    readonly finished: boolean;
    readonly restore: InstallationRestore;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const when = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(value));
  const counts = [
    { key: "effects", count: restore.effectsHeld },
    { key: "jobs", count: restore.jobsAwaitingReconciliation },
    { key: "workers", count: restore.workersRevoked },
  ] as const;
  return (
    <Panel
      data-testid="restore-record"
      title={translate("installation.restore.record.heading")}
    >
      <DetailList>
        <DetailItem
          title={translate("installation.restore.record.restoredFrom")}
        >
          <BackupName name={restore.backupName} />
        </DetailItem>
        <DetailItem title={translate("installation.restore.record.cutoff")}>
          {restore.cutoffAt === null
            ? translate("installation.restore.record.notRecorded")
            : when(restore.cutoffAt)}
        </DetailItem>
        <DetailItem title={translate("installation.restore.record.ran")}>
          {when(restore.restoredAt)}
        </DetailItem>
        {counts.map(({ key, count }) => (
          <DetailItem
            key={key}
            title={count === 0
              ? null
              : translate(`installation.restore.record.${key}.title`, {
                count,
              })}
          >
            {count === 0
              ? translate(`installation.restore.record.${key}.none`)
              : key === "workers" && finished
              ? translate("installation.restore.record.workers.bodyFinished")
              : translate(`installation.restore.record.${key}.body`)}
          </DetailItem>
        ))}
      </DetailList>
    </Panel>
  );
}
