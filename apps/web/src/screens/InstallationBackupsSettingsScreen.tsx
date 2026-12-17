import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fieldDescription, FormField } from "@/components/form-field";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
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
import type { MessageKey } from "@bakery/i18n";
import type {
  BackupOffsite,
  BackupOffsiteVerification,
  BackupPointInTime,
  BackupSchedule,
  BackupStatus,
} from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { AdministratorsOnly } from "./AdministratorsOnly.tsx";
import {
  BACKUPS_GUIDE_HREF,
  BACKUPS_RUNNER_GUIDE_HREF,
  spanSince,
} from "./backups/backups-model.ts";
import {
  keysRequired,
  localTimeOfDay,
  localWeeklyTime,
  type OffsiteDraft,
  offsiteProblems,
  offsiteReady,
  offsiteRequiredProblems,
  pointInTimeView,
  type SaveFailure,
  type ScheduleDraft,
  scheduleProblems,
  scheduleReady,
  VERIFY_KEYS,
} from "./backups/backups-settings-model.ts";
import {
  RunnerKeyDialog,
  type RunnerKeyView,
} from "./backups/RunnerKeyDialog.tsx";
import { useFormatters } from "./InstallationBackupsScreen.tsx";
import { LoadFailed, LoadingArea, useOffline } from "../shell/offline-read.tsx";
import { ActionLink } from "./action-link.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ConfirmDialog } from "./settings-kit/confirm-dialog.tsx";
import { DismissibleNotice } from "./settings-kit/dismissible-notice.tsx";
import { ExternalLink } from "./settings-kit/external-link.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export const BACKUPS_PATH = "/installation/backups";

export type SettingsScreenState = "notFound" | "ready";

export type SectionLoad = "loading" | "error" | "ready";

export type SectionName = "schedule" | "offsite" | "pointInTime" | "service";

export type SectionStatus = "idle" | "saving" | "saved" | SaveFailure;

export type VerifyView =
  | { readonly state: "idle" }
  | { readonly state: "running" }
  | { readonly state: "failed" }
  | {
    readonly state: "done";
    readonly result: BackupOffsiteVerification;
  };

export type ScheduleSectionProps = {
  readonly saved: BackupSchedule;
  readonly draft: ScheduleDraft;
  readonly status: SectionStatus;
  readonly onChange: (patch: Partial<ScheduleDraft>) => void;
  readonly onSave: () => void;
  readonly onDismiss: () => void;
};

export type OffsiteSectionProps = {
  readonly saved: BackupOffsite;
  readonly draft: OffsiteDraft;
  readonly status: SectionStatus;
  readonly keysCleared: boolean;
  readonly endpointRefusal: MessageKey | null;
  readonly verify: VerifyView;
  readonly onChange: (field: keyof OffsiteDraft, value: string) => void;
  readonly onSave: () => void;
  readonly onVerify: () => void;
  readonly onDismiss: () => void;
};

export type PointInTimeSectionProps = {
  readonly saved: BackupPointInTime;
  readonly status: SectionStatus;
  readonly confirmingOff: boolean;
  readonly lastChange: boolean;
  readonly onTurnOn: () => void;
  readonly onAskOff: () => void;
  readonly onConfirmOff: () => void;
  readonly onCancelOff: () => void;
  readonly onDismiss: () => void;
};

export type ServiceSectionProps = {
  readonly status: BackupStatus;
  readonly runnerKey: RunnerKeyView;
  readonly confirmingReplace: boolean;
  readonly onAskReplace: () => void;
  readonly onCancelReplace: () => void;
  readonly onReplace: () => void;
  readonly onMake: () => void;
  readonly onKeyDone: () => void;
};

export type InstallationBackupsSettingsScreenProps = {
  readonly state: SettingsScreenState;
  readonly offline: boolean;
  readonly nowMs: number;
  readonly load: Readonly<Record<SectionName, SectionLoad>>;
  readonly schedule: ScheduleSectionProps | null;
  readonly offsite: OffsiteSectionProps | null;
  readonly pointInTime: PointInTimeSectionProps | null;
  readonly service: ServiceSectionProps | null;
  readonly onRetry: (section: SectionName) => void;
  readonly onNavigate: (path: string) => void;
};

const SECTIONS: readonly SectionName[] = [
  "schedule",
  "offsite",
  "pointInTime",
  "service",
];

const SECTION_NAME: Readonly<
  Record<"schedule" | "offsite" | "pitr", MessageKey>
> = {
  schedule: "installation.backups.settings.schedule",
  offsite: "installation.backups.settings.offsite",
  pitr: "installation.backups.settings.pitr",
};

function SaveToast(
  { status, section, saved, extra, onDismiss }: {
    readonly status: SectionStatus;
    readonly section: keyof typeof SECTION_NAME;
    readonly saved: MessageKey;
    readonly extra?: ReactNode;
    readonly onDismiss: () => void;
  },
) {
  const { translate } = useI18n();
  if (
    status === "idle" || status === "saving" ||
    status === "destinationUnreachable" || status === "destinationPrivate"
  ) return null;
  const failure: Readonly<
    Record<
      Exclude<SaveFailure, "destinationUnreachable" | "destinationPrivate">,
      MessageKey
    >
  > = {
    stale: "installation.backups.settings.stale",
    invalid: "installation.backups.settings.invalid",
    credentialsRequired:
      "installation.backups.settings.offsite.credentialsRequired",
    unavailable: section === "offsite"
      ? "installation.backups.settings.offsite.unavailable"
      : "installation.backups.settings.failed",
    failed: "installation.backups.settings.failed",
  };
  const ok = status === "saved";
  return (
    <DismissibleNotice
      data-result={ok ? "saved" : status}
      onDismiss={onDismiss}
      tone={ok ? "success" : "error"}
    >
      {ok ? translate(saved) : translate(failure[status], {
        section: translate(SECTION_NAME[section]),
      })}
      {extra}
    </DismissibleNotice>
  );
}

export function InstallationBackupsSettingsScreen(
  props: InstallationBackupsSettingsScreenProps,
) {
  const { translate } = useI18n();
  const { state } = props;
  const disconnected = useOffline();
  const nothingYet = Object.values(props.load).every((load) =>
    load === "loading"
  );
  const everyReadFailed = Object.values(props.load).every((load) =>
    load === "error"
  );
  if (state === "notFound") {
    return (
      <AdministratorsOnly
        body="installation.backups.notFound.body"
        page="installation-backups-settings"
        title="installation.backups.notFound.title"
      />
    );
  }
  return (
    <PageFrame data-page="installation-backups-settings">
      <div className="flex">
        <ActionLink
          className="text-foreground"
          href={BACKUPS_PATH}
          onActivate={() => props.onNavigate(BACKUPS_PATH)}
        >
          {translate("installation.backups.settings.page.back")}
        </ActionLink>
      </div>
      <PageTitle
        subtitle={translate(
          "installation.backups.settings.page.description",
        )}
        title={translate("installation.backups.settings.page.title")}
      />
      {props.offline && !(disconnected && nothingYet)
        ? (
          <Notice data-result="offline" role="status" tone="warning">
            {translate("installation.backups.settings.offline")}
          </Notice>
        )
        : null}
      {everyReadFailed
        ? (
          <LoadFailed
            action={
              <LoadFailedAction
                disabled={props.offline}
                onClick={() => SECTIONS.forEach(props.onRetry)}
              >
                {translate("core.actions.retry")}
              </LoadFailedAction>
            }
            data-result="load-failed"
            title={translate("installation.backups.settings.error")}
          />
        )
        : <BackupSettingsSections {...props} />}
    </PageFrame>
  );
}

function BackupSettingsSections(props: InstallationBackupsSettingsScreenProps) {
  const { translate } = useI18n();
  return (
    <>
      {props.load.schedule !== "ready" || props.schedule === null
        ? (
          <SectionPlaceholder
            load={props.load.schedule}
            offline={props.offline}
            onRetry={() => props.onRetry("schedule")}
            section="schedule"
            title={translate(SECTION_NAME.schedule)}
          />
        )
        : (
          <ScheduleSection
            {...props.schedule}
            nowMs={props.nowMs}
            offline={props.offline}
          />
        )}
      {props.load.offsite !== "ready" || props.offsite === null
        ? (
          <SectionPlaceholder
            load={props.load.offsite}
            offline={props.offline}
            onRetry={() => props.onRetry("offsite")}
            section="offsite"
            title={translate(SECTION_NAME.offsite)}
          />
        )
        : <OffsiteSection {...props.offsite} offline={props.offline} />}
      {props.load.pointInTime !== "ready" || props.pointInTime === null
        ? (
          <SectionPlaceholder
            load={props.load.pointInTime}
            offline={props.offline}
            onRetry={() => props.onRetry("pointInTime")}
            section="pitr"
            title={translate(SECTION_NAME.pitr)}
          />
        )
        : (
          <PointInTimeSection
            {...props.pointInTime}
            nowMs={props.nowMs}
            offline={props.offline}
          />
        )}
      {props.load.service !== "ready" || props.service === null
        ? (
          <SectionPlaceholder
            load={props.load.service}
            offline={props.offline}
            onRetry={() => props.onRetry("service")}
            section="service"
            title={translate("installation.backups.service.title")}
          />
        )
        : (
          <ServiceSection
            {...props.service}
            nowMs={props.nowMs}
            offline={props.offline}
          />
        )}
    </>
  );
}

function SectionPlaceholder(
  props: {
    readonly load: SectionLoad;
    readonly offline: boolean;
    readonly onRetry: () => void;
    readonly section: string;
    readonly title: string;
  },
) {
  const { translate } = useI18n();
  return (
    <Panel
      data-section={props.section}
      data-section-load={props.load}
      title={props.title}
    >
      {props.load === "error"
        ? (
          <Notice
            action={
              <Button
                disabled={props.offline}
                onClick={props.onRetry}
                type="button"
                variant="outline"
              >
                {translate("core.actions.retry")}
              </Button>
            }
            data-result="load-failed"
            role="alert"
            tone="error"
          >
            {translate("installation.backups.settings.error")}
          </Notice>
        )
        : (
          <LoadingArea>
            <SkeletonRows
              label={translate("installation.backups.settings.loading")}
              rows={2}
              role="status"
            />
          </LoadingArea>
        )}
    </Panel>
  );
}

function ScheduleSection(
  props: ScheduleSectionProps & {
    readonly nowMs: number;
    readonly offline: boolean;
  },
) {
  const { translate, locale, timeZone } = useI18n();
  const ids = {
    interval: useId(),
    time: useId(),
    days: useId(),
    enabled: useId(),
  };
  const { draft, status } = props;
  const saving = status === "saving";
  const problems = scheduleProblems(draft);
  const hourly = draft.interval === "hourly";
  const weekly = draft.interval === "weekly"
    ? localWeeklyTime(draft.time, props.nowMs, locale, timeZone)
    : null;
  const daily = draft.interval === "daily"
    ? localTimeOfDay(draft.time, props.nowMs, locale, timeZone)
    : null;
  const localHint = weekly !== null
    ? translate("installation.backups.settings.schedule.localWeekly", weekly)
    : daily !== null
    ? translate("installation.backups.settings.schedule.local", { time: daily })
    : undefined;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || props.offline) return;
    if (scheduleReady(draft)) {
      props.onSave();
      return;
    }
    const firstInvalid = problems.time !== undefined ||
        problems.minute !== undefined
      ? ids.time
      : ids.days;
    document.getElementById(firstInvalid)?.focus();
  };
  const timeError = hourly ? problems.minute : problems.time;
  const timeErrorText = timeError === undefined
    ? undefined
    : translate(timeError);
  const timeHint = hourly
    ? translate("installation.backups.settings.schedule.minute.hint")
    : localHint;
  const daysError = problems.daysToKeep === undefined
    ? undefined
    : translate(problems.daysToKeep);
  const daysHint = translate(
    "installation.backups.settings.schedule.days.hint",
  );
  return (
    <Panel
      data-section="schedule"
      title={translate("installation.backups.settings.schedule")}
    >
      <form
        aria-busy={saving || undefined}
        className="flex min-w-0 flex-col gap-4"
        data-form="schedule"
        noValidate
        onSubmit={submit}
      >
        <div className="flex items-center gap-3">
          <Switch
            checked={draft.enabled}
            data-field="schedule-enabled"
            disabled={saving || props.offline}
            id={ids.enabled}
            onCheckedChange={(checked) => props.onChange({ enabled: checked })}
          />
          <Label htmlFor={ids.enabled}>
            {translate("installation.backups.settings.schedule.enabled")}
          </Label>
        </div>
        <div className="flex w-full max-w-xs flex-col gap-2">
          <Label htmlFor={ids.interval}>
            {translate("installation.backups.settings.schedule.interval")}
          </Label>
          <NativeSelect
            className="w-full"
            data-field="interval"
            disabled={saving || props.offline}
            id={ids.interval}
            onChange={(event) => {
              const interval = event.target.value as ScheduleDraft["interval"];
              props.onChange({
                interval,
                ...(hourly && interval !== "hourly" ? { time: "03:00" } : {}),
              });
            }}
            value={draft.interval}
          >
            <NativeSelectOption value="hourly">
              {translate("installation.backups.interval.hourly")}
            </NativeSelectOption>
            <NativeSelectOption value="daily">
              {translate("installation.backups.interval.daily")}
            </NativeSelectOption>
            <NativeSelectOption value="weekly">
              {translate("installation.backups.interval.weekly")}
            </NativeSelectOption>
          </NativeSelect>
        </div>
        <div className="w-full max-w-xs">
          <FormField
            error={timeErrorText}
            hint={timeHint}
            htmlFor={ids.time}
            label={translate(
              hourly
                ? "installation.backups.settings.schedule.minute"
                : "installation.backups.settings.schedule.time",
            )}
          >
            <Input
              aria-describedby={fieldDescription(
                ids.time,
                timeErrorText,
                timeHint,
              )}
              aria-invalid={timeErrorText === undefined ? undefined : true}
              autoComplete="off"
              disabled={saving || props.offline}
              id={ids.time}
              inputMode="numeric"
              name={hourly ? "minute" : "time"}
              onChange={(event) =>
                props.onChange(
                  hourly
                    ? { minute: event.target.value }
                    : { time: event.target.value },
                )}
              placeholder={hourly ? "0" : "03:00"}
              type="text"
              value={hourly ? draft.minute : draft.time}
            />
          </FormField>
        </div>
        <div className="w-full max-w-xs">
          <FormField
            error={daysError}
            hint={daysHint}
            htmlFor={ids.days}
            label={translate("installation.backups.settings.schedule.days")}
          >
            <Input
              aria-describedby={fieldDescription(ids.days, daysError, daysHint)}
              aria-invalid={daysError === undefined ? undefined : true}
              autoComplete="off"
              disabled={saving || props.offline}
              id={ids.days}
              inputMode="numeric"
              name="daysToKeep"
              onChange={(event) =>
                props.onChange({ daysToKeep: event.target.value })}
              type="text"
              value={draft.daysToKeep}
            />
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          <BusyButton
            busy={saving}
            className="h-11 md:h-9"
            data-action="save-schedule"
            disabled={props.offline}
            type="submit"
          >
            {translate(
              saving
                ? "installation.backups.settings.schedule.saving"
                : "installation.backups.settings.schedule.save",
            )}
          </BusyButton>
        </div>
        <SaveToast
          onDismiss={props.onDismiss}
          saved="installation.backups.settings.saved.schedule"
          section="schedule"
          status={status}
        />
      </form>
    </Panel>
  );
}

function VerifyResult({ verify }: { readonly verify: VerifyView }) {
  const { translate, locale } = useI18n();
  if (verify.state === "idle" || verify.state === "running") return null;
  if (verify.state === "failed") {
    return (
      <Notice data-result="verify" role="alert" tone="error">
        {translate("installation.backups.settings.verify.failed")}
      </Notice>
    );
  }
  const { outcome, detail, checkedAt } = verify.result;
  if (outcome === "verified") {
    const time = new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(checkedAt));
    return (
      <div
        className="flex flex-wrap items-center gap-2"
        data-outcome={outcome}
        data-result="verify"
      >
        <ToneBadge tone="success">{translate(VERIFY_KEYS.verified)}</ToneBadge>
        <p className="m-0 text-xs text-muted-foreground">
          {translate("installation.backups.utc", {
            time: translate("installation.backups.settings.verify.checked", {
              time,
            }),
          })}
        </p>
      </div>
    );
  }
  return (
    <Notice
      data-outcome={outcome}
      data-result="verify"
      role="status"
      tone={outcome === "not_configured" ? "information" : "error"}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span>{translate(VERIFY_KEYS[outcome])}</span>
        {outcome === "destination_refused" && detail !== null && detail !== ""
          ? <DataText data-value="verify-detail">{detail}</DataText>
          : null}
      </div>
    </Notice>
  );
}

function OffsiteSection(
  props: OffsiteSectionProps & { readonly offline: boolean },
) {
  const { translate } = useI18n();
  const ids = {
    endpoint: useId(),
    region: useId(),
    bucket: useId(),
    prefix: useId(),
    accessKeyId: useId(),
    secretAccessKey: useId(),
  };
  const { draft, saved, status, verify } = props;
  const saving = status === "saving";
  const testing = verify.state === "running";
  const [attempted, setAttempted] = useState(false);
  const found = offsiteProblems(draft, saved);
  const problems = attempted
    ? { ...offsiteRequiredProblems(draft), ...found }
    : found;
  const ready = offsiteReady(draft, saved);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || props.offline) return;
    if (ready) {
      props.onSave();
      return;
    }
    setAttempted(true);
    const forced = { ...offsiteRequiredProblems(draft), ...found };
    const order = [
      ["endpoint", ids.endpoint],
      ["region", ids.region],
      ["bucket", ids.bucket],
      ["prefix", ids.prefix],
      [
        "keys",
        draft.accessKeyId !== "" && draft.secretAccessKey === ""
          ? ids.secretAccessKey
          : ids.accessKeyId,
      ],
    ] as const;
    const first = order.find(([field]) => forced[field] !== undefined);
    if (first !== undefined) document.getElementById(first[1])?.focus();
  };
  const keyHint = saved.configured
    ? keysRequired(draft, saved)
      ? translate("installation.backups.settings.offsite.keys.needed")
      : translate("installation.backups.settings.offsite.keys.saved")
    : translate("installation.backups.settings.offsite.keys.none");
  const keysError = problems.keys === undefined
    ? undefined
    : translate(problems.keys);
  const accessError = draft.accessKeyId === "" ? keysError : undefined;
  const secretError = draft.secretAccessKey === "" &&
      draft.accessKeyId !== ""
    ? keysError
    : undefined;
  const reveal = {
    show: translate("installation.backups.settings.offsite.keys.show"),
    hide: translate("installation.backups.settings.offsite.keys.hide"),
  };
  useEffect(() => {
    if (props.endpointRefusal !== null) {
      document.getElementById(ids.endpoint)?.focus();
    }
  }, [props.endpointRefusal, ids.endpoint]);
  const text = (
    field: "endpoint" | "region" | "bucket" | "prefix",
    label: MessageKey,
    hint?: MessageKey,
  ) => {
    const problem = field === "endpoint"
      ? problems.endpoint ?? props.endpointRefusal ?? undefined
      : problems[field];
    const errorText = problem === undefined ? undefined : translate(problem);
    const hintText = hint === undefined ? undefined : translate(hint);
    return (
      <div className="w-full">
        <FormField
          error={errorText}
          hint={hintText}
          htmlFor={ids[field]}
          label={translate(label)}
          required={field !== "prefix"}
        >
          <Input
            aria-describedby={fieldDescription(ids[field], errorText, hintText)}
            aria-invalid={errorText === undefined ? undefined : true}
            aria-required={field !== "prefix" || undefined}
            autoComplete="off"
            disabled={saving || props.offline}
            id={ids[field]}
            inputMode={field === "endpoint" ? "url" : "text"}
            name={field}
            onChange={(event) => props.onChange(field, event.target.value)}
            required={field !== "prefix"}
            type="text"
            value={draft[field]}
          />
        </FormField>
      </div>
    );
  };
  return (
    <Panel
      data-section="offsite"
      title={translate("installation.backups.settings.offsite")}
    >
      <form
        aria-busy={saving || undefined}
        className="flex min-w-0 flex-col gap-4"
        data-form="offsite"
        noValidate
        onSubmit={submit}
      >
        {text(
          "endpoint",
          "installation.backups.settings.offsite.endpoint",
          "installation.backups.settings.offsite.endpoint.hint",
        )}
        {text("region", "installation.backups.settings.offsite.region")}
        {text("bucket", "installation.backups.settings.offsite.bucket")}
        {text("prefix", "installation.backups.settings.offsite.prefix")}
        <FormField
          error={accessError}
          hint={keyHint}
          htmlFor={ids.accessKeyId}
          label={translate("installation.backups.settings.offsite.accessKeyId")}
        >
          <SecretInput
            aria-describedby={fieldDescription(
              ids.accessKeyId,
              accessError,
              keyHint,
            )}
            autoComplete="new-password"
            disabled={saving || props.offline}
            id={ids.accessKeyId}
            invalid={accessError !== undefined}
            name="accessKeyId"
            onChange={(event) =>
              props.onChange("accessKeyId", event.target.value)}
            revealLabels={reveal}
            value={draft.accessKeyId}
          />
        </FormField>
        <FormField
          error={secretError}
          hint={keyHint}
          htmlFor={ids.secretAccessKey}
          label={translate(
            "installation.backups.settings.offsite.secretAccessKey",
          )}
        >
          <SecretInput
            aria-describedby={fieldDescription(
              ids.secretAccessKey,
              secretError,
              keyHint,
            )}
            autoComplete="new-password"
            disabled={saving || props.offline}
            id={ids.secretAccessKey}
            invalid={secretError !== undefined}
            name="secretAccessKey"
            onChange={(event) =>
              props.onChange("secretAccessKey", event.target.value)}
            revealLabels={reveal}
            value={draft.secretAccessKey}
          />
        </FormField>
        {problems.keys !== undefined && draft.accessKeyId !== "" &&
            draft.secretAccessKey !== ""
          ? (
            <p className="m-0 text-sm text-destructive" role="alert">
              {translate(problems.keys)}
            </p>
          )
          : null}
        <div className="flex flex-wrap gap-2">
          <BusyButton
            busy={saving}
            className="h-11 md:h-9"
            data-action="save-offsite"
            disabled={props.offline || testing}
            type="submit"
          >
            {translate("installation.backups.settings.offsite.save")}
          </BusyButton>
          <BusyButton
            busy={testing}
            className="h-11 md:h-9"
            data-action="test-offsite"
            disabled={props.offline || saving}
            onClick={props.onVerify}
            type="button"
            variant="outline"
          >
            {translate(
              testing
                ? "installation.backups.settings.offsite.testing"
                : "installation.backups.settings.offsite.test",
            )}
          </BusyButton>
        </div>
        <VerifyResult verify={verify} />
        <SaveToast
          extra={status === "unavailable"
            ? (
              <>
                {" "}
                <ExternalLink href={BACKUPS_GUIDE_HREF}>
                  {translate("installation.backups.empty.guide")}
                </ExternalLink>
              </>
            )
            : props.keysCleared && status !== "saved"
            ? ` ${translate("installation.backups.settings.offsite.cleared")}`
            : undefined}
          onDismiss={props.onDismiss}
          saved="installation.backups.settings.saved.offsite"
          section="offsite"
          status={status}
        />
      </form>
    </Panel>
  );
}

function PointInTimeSection(
  props: PointInTimeSectionProps & {
    readonly nowMs: number;
    readonly offline: boolean;
  },
) {
  const { translate, locale } = useI18n();
  const switchId = useId();
  const format = useFormatters();
  const { saved, status } = props;
  const saving = status === "saving";
  const view = pointInTimeView(saved);
  const minute = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(iso));
  return (
    <Panel
      data-section="pitr"
      title={translate("installation.backups.settings.pitr")}
    >
      <div className="flex items-center gap-3">
        <Switch
          aria-busy={saving || undefined}
          checked={saved.enabled}
          data-field="pitr-enabled"
          disabled={props.offline}
          id={switchId}
          onCheckedChange={(checked) => {
            if (saving) return;
            if (checked) props.onTurnOn();
            else props.onAskOff();
          }}
        />
        <Label htmlFor={switchId}>
          {translate("installation.backups.settings.pitr.label")}
        </Label>
      </div>
      {view.kind === "window"
        ? (
          <div className="flex flex-col gap-1" data-result="pitr-window">
            <p className="m-0 text-sm">
              {translate("installation.backups.settings.pitr.window", {
                earliest: minute(view.earliest),
                latest: minute(view.latest),
              })}
            </p>
            <p className="m-0 text-sm text-muted-foreground">
              {translate("installation.backups.settings.pitr.reported", {
                ago: format.ago(spanSince(view.reportedAt, props.nowMs)),
              })}
            </p>
          </div>
        )
        : view.kind === "waiting"
        ? (
          <p
            className="m-0 text-sm text-muted-foreground"
            data-result="pitr-waiting"
          >
            {translate("installation.backups.settings.pitr.pending")}
          </p>
        )
        : null}
      <SaveToast
        onDismiss={props.onDismiss}
        saved={props.lastChange
          ? "installation.backups.settings.saved.pitrOn"
          : "installation.backups.settings.saved.pitrOff"}
        section="pitr"
        status={status}
      />
      <ConfirmDialog
        busy={saving}
        cancelAction={
          <Button
            data-action="pitr-cancel"
            onClick={props.onCancelOff}
            type="button"
            variant="outline"
          >
            {translate("installation.backups.settings.pitr.confirm.cancel")}
          </Button>
        }
        confirmAction={
          <BusyButton
            busy={saving}
            data-action="pitr-confirm"
            onClick={props.onConfirmOff}
            type="button"
            variant="destructive"
          >
            {translate("installation.backups.settings.pitr.confirm.turnOff")}
          </BusyButton>
        }
        data-dialog="pitr-off"
        onOpenChange={(open) => {
          if (!open) props.onCancelOff();
        }}
        open={props.confirmingOff}
        title={translate("installation.backups.settings.pitr.confirm.title")}
      >
        {translate("installation.backups.settings.pitr.confirm.body")}
      </ConfirmDialog>
    </Panel>
  );
}

function ServiceSection(
  props: ServiceSectionProps & {
    readonly offline: boolean;
    readonly nowMs: number;
  },
) {
  const { translate } = useI18n();
  const format = useFormatters();
  const { status } = props;
  const configured = status.runnerConfigured;
  const lastUsed = status.runnerLastUsedAt;
  const issuing = props.runnerKey.phase === "issuing";
  return (
    <Panel
      data-section="service"
      title={translate("installation.backups.service.title")}
    >
      <DetailList>
        <DetailItem
          data-fact="key"
          title={translate("installation.backups.settings.service.key")}
        >
          {!configured
            ? translate("installation.backups.settings.service.none")
            : lastUsed === null
            ? (
              <>
                {translate(
                  "installation.backups.settings.service.madeNotUsed.lead",
                )}
                <ExternalLink href={BACKUPS_RUNNER_GUIDE_HREF}>
                  {translate(
                    "installation.backups.settings.service.madeNotUsed.guide",
                  )}
                </ExternalLink>
                {translate(
                  "installation.backups.settings.service.madeNotUsed.tail",
                )}
              </>
            )
            : translate("installation.backups.settings.service.inUse", {
              ago: format.ago(spanSince(lastUsed, props.nowMs)),
            })}
        </DetailItem>
      </DetailList>
      {props.runnerKey.phase === "failed"
        ? (
          <Notice data-result="key-failed" role="alert" tone="error">
            {translate("installation.backups.key.failed")}
          </Notice>
        )
        : null}
      <div className="flex flex-wrap gap-2">
        {configured
          ? (
            <Button
              data-action="replace-key"
              disabled={props.offline || issuing}
              onClick={props.onAskReplace}
              type="button"
              variant="outline"
            >
              {translate("installation.backups.settings.service.replace")}
            </Button>
          )
          : (
            <BusyButton
              busy={issuing}
              data-action="make-key"
              disabled={props.offline}
              onClick={props.onMake}
              type="button"
              variant="outline"
            >
              {translate("installation.backups.empty.makeKey")}
            </BusyButton>
          )}
      </div>
      <ConfirmDialog
        cancelAction={
          <Button
            data-action="replace-cancel"
            onClick={props.onCancelReplace}
            type="button"
            variant="outline"
          >
            {translate("installation.backups.settings.service.replace.cancel")}
          </Button>
        }
        confirmAction={
          <Button
            data-action="replace-confirm"
            onClick={props.onReplace}
            type="button"
            variant="destructive"
          >
            {translate("installation.backups.settings.service.replace.confirm")}
          </Button>
        }
        data-dialog="replace-key"
        onOpenChange={(open) => {
          if (!open) props.onCancelReplace();
        }}
        open={props.confirmingReplace}
        title={translate("installation.backups.settings.service.replace.title")}
      >
        {translate("installation.backups.settings.service.replace.body")}
      </ConfirmDialog>
      <RunnerKeyDialog onDone={props.onKeyDone} runnerKey={props.runnerKey} />
    </Panel>
  );
}
