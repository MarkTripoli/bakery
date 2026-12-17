import type { MessageKey } from "@bakery/i18n";
import { DataTable, StackedRow } from "@/components/ui/data-table";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { ToneBadge } from "@/components/tone-badge";
import { LoadFailedAction } from "@/components/load-failed";
import {
  DataText,
  DetailItem,
  DetailList,
  Notice as NoticeBox,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import type {
  BackupDrill,
  BackupOffsite,
  BackupPointInTime,
  BackupRun,
  BackupSchedule,
  BackupStatus,
} from "../api/client.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { AdministratorsOnly } from "./AdministratorsOnly.tsx";
import { ShellSlot } from "../shell/shell-slots.tsx";
import {
  RunnerKeyDialog,
  type RunnerKeyView,
} from "./backups/RunnerKeyDialog.tsx";
import {
  backupNotice,
  BACKUPS_DRILL_GUIDE_HREF,
  BACKUPS_RESTORE_GUIDE_HREF,
  BACKUPS_RUNNER_GUIDE_HREF,
  drillResult,
  isBackingUp,
  isQuiet,
  keptInKey,
  nextBackup,
  type Notice,
  offsiteWords,
  type Phrase,
  pointInTimeWords,
  restoreCheckFact,
  runResult,
  scheduleWords,
  type SettingsWord,
  sizeOf,
  type Span,
  spanOfSeconds,
  spanSince,
  startedByKey,
  takenAt,
} from "./backups/backups-model.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";
import { ActionLink } from "./action-link.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ExternalLink } from "./settings-kit/external-link.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { StatTile } from "./settings-kit/stat-tile.tsx";

const DETAIL_SEPARATOR = " \u00b7 ";

export const BACKUPS_SETTINGS_PATH = "/installation/backups/settings";
export const BACKUPS_RESTORE_PATH = "/installation/restore";

export type BackupsScreenState = "loading" | "error" | "notFound" | "ready";

export type BackupsListState = {
  readonly state: "loading" | "error" | "ready";
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
};

export type InstallationBackupsScreenProps = {
  readonly state: BackupsScreenState;
  readonly nowMs: number;
  readonly status: BackupStatus | null;
  readonly runs: BackupsListState & { readonly rows: readonly BackupRun[] };
  readonly drills: BackupsListState & { readonly rows: readonly BackupDrill[] };
  readonly schedule: BackupSchedule | null;
  readonly offsite: BackupOffsite | null;
  readonly pointInTime: BackupPointInTime | null;
  readonly restoreHeld: boolean;
  readonly starting: boolean;
  readonly startFailed: boolean;
  readonly runnerKey: RunnerKeyView;
  readonly onRetry: () => void;
  readonly onRetryRuns: () => void;
  readonly onRetryDrills: () => void;
  readonly onMoreRuns: () => void;
  readonly onMoreDrills: () => void;
  readonly onStart: () => void;
  readonly onMakeKey: () => void;
  readonly onKeyDone: () => void;
  readonly onNavigate: (path: string) => void;
};

type Formatters = {
  readonly utc: (iso: string) => string;
  readonly local: (iso: string) => string | null;
  readonly span: (span: Span) => string;
  readonly ago: (span: Span) => string;
  readonly size: (sizeBytes: string | null) => string;
  readonly phrase: (phrase: Phrase) => string;
  readonly word: (word: SettingsWord) => string;
};

export function useFormatters(): Formatters {
  const { translate, locale, timeZone } = useI18n();
  const utcFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  const localFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const utc = (iso: string) =>
    translate("installation.backups.utc", {
      time: utcFormat.format(new Date(iso)),
    });
  const local = (iso: string) => {
    const shown = localFormat.format(new Date(iso));
    return shown === utcFormat.format(new Date(iso))
      ? null
      : translate("installation.backups.local", { time: shown });
  };
  const span = (value: Span) =>
    new Intl.NumberFormat(locale, {
      style: "unit",
      unit: value.unit,
      unitDisplay: "long",
    }).format(value.value);
  const ago = (value: Span) =>
    translate("installation.backups.ago", { span: span(value) });
  const size = (sizeBytes: string | null) => {
    const parts = sizeOf(sizeBytes);
    if (parts === null) return "—";
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit: parts.unit,
      unitDisplay: "short",
      maximumFractionDigits: parts.unit === "byte" ? 0 : 1,
    }).format(parts.value);
  };
  const phrase = (value: Phrase): string => {
    const { values } = value;
    return translate(value.key, {
      ...(values.ago === undefined ? {} : { ago: ago(values.ago) }),
      ...(values.age === undefined ? {} : { age: span(values.age) }),
      ...(values.time === undefined ? {} : { time: utc(values.time) }),
      ...(values.percent === undefined ? {} : { percent: values.percent }),
      ...(values.cause === undefined ? {} : { cause: translate(values.cause) }),
      ...(values.fix === undefined ? {} : { fix: translate(values.fix) }),
    });
  };
  const word = (value: SettingsWord) =>
    translate(value.key, {
      ...(value.values.interval === undefined
        ? {}
        : { interval: translate(value.values.interval) }),
      ...(value.values.time === undefined ? {} : { time: value.values.time }),
    });
  return { utc, local, span, ago, size, phrase, word };
}

export function InstallationBackupsScreen(
  props: InstallationBackupsScreenProps,
) {
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const { state, status } = props;

  if (state === "notFound") {
    return (
      <AdministratorsOnly
        body="installation.backups.notFound.body"
        page="installation-backups"
        title="installation.backups.notFound.title"
      />
    );
  }

  const noRunner = state === "ready" && status !== null &&
    !status.runnerConfigured;

  const headerActions = state === "ready" && status !== null
    ? (
      <div className="flex flex-wrap items-center gap-2">
        <ActionLink
          appearance="button"
          href={BACKUPS_SETTINGS_PATH}
          onActivate={() => props.onNavigate(BACKUPS_SETTINGS_PATH)}
        >
          {translate("installation.backups.settings.open")}
        </ActionLink>
        {noRunner ? null : (
          <BusyButton
            busy={props.starting}
            disabled={isBackingUp(status)}
            onClick={props.onStart}
            type="button"
          >
            {translate(
              isBackingUp(status) || props.starting
                ? "installation.backups.start.busy"
                : "installation.backups.start.label",
            )}
          </BusyButton>
        )}
      </div>
    )
    : null;

  return (
    <PageFrame data-page="installation-backups" wide>
      {phone || headerActions === null
        ? null
        : <ShellSlot name="actions">{headerActions}</ShellSlot>}
      <PageTitle
        actions={phone ? headerActions ?? undefined : undefined}
        subtitle={translate("installation.backups.description")}
        title={translate("installation.backups.title")}
      />
      {state === "loading"
        ? (
          <LoadingArea page>
            <Panel>
              <SkeletonRows
                label={translate("installation.backups.loading")}
                rows={4}
              />
            </Panel>
          </LoadingArea>
        )
        : state === "error" || status === null
        ? (
          <LoadFailed
            action={
              <LoadFailedAction onClick={props.onRetry}>
                {translate("core.actions.retry")}
              </LoadFailedAction>
            }
            data-result="load-failed"
            title={translate("installation.backups.error")}
          />
        )
        : noRunner
        ? <NoRunner {...props} />
        : <Ready {...props} status={status} />}
      <RunnerKeyDialog onDone={props.onKeyDone} runnerKey={props.runnerKey} />
    </PageFrame>
  );
}

function NoRunner(props: InstallationBackupsScreenProps) {
  const { translate } = useI18n();
  return (
    <>
      <Panel>
        <Empty data-state-name="no-runner">
          <EmptyHeader>
            <h2 className="m-0 text-lg font-medium tracking-tight">
              {translate("installation.backups.empty.title")}
            </h2>
            <EmptyDescription>
              {translate("installation.backups.empty.body")}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <BusyButton
                busy={props.runnerKey.phase === "issuing"}
                onClick={props.onMakeKey}
                type="button"
              >
                {translate("installation.backups.empty.makeKey")}
              </BusyButton>
              <ExternalLink
                className="whitespace-nowrap"
                href={BACKUPS_RUNNER_GUIDE_HREF}
                newTabHint="spoken"
              >
                {translate("installation.backups.empty.guide")}
              </ExternalLink>
            </div>
          </EmptyContent>
        </Empty>
      </Panel>
      {props.runnerKey.phase === "failed"
        ? (
          <NoticeBox data-result="key-failed" role="alert" tone="error">
            {translate("installation.backups.key.failed")}
          </NoticeBox>
        )
        : null}
    </>
  );
}

function Ready(
  props: InstallationBackupsScreenProps & { readonly status: BackupStatus },
) {
  const { status } = props;
  const notice = backupNotice({
    status,
    latest: props.runs.rows[0] ?? null,
    offsiteConfigured: props.offsite === null ? null : props.offsite.configured,
    nowMs: props.nowMs,
  });
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <StatusNotice notice={notice} />
      {props.startFailed ? <StartFailed /> : null}
      <Facts {...props} notice={notice} />
      <RunList {...props} />
      <DrillList {...props} />
      <SettingsCard {...props} />
      <ServiceCard {...props} status={status} />
      <RestoringCard {...props} />
    </div>
  );
}

function StartFailed() {
  const { translate } = useI18n();
  return (
    <NoticeBox data-result="start-failed" role="alert" tone="error">
      {translate("installation.backups.start.failed")}
    </NoticeBox>
  );
}

function StatusNotice(
  { notice }: { readonly notice: Notice },
) {
  const { translate } = useI18n();
  const format = useFormatters();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <NoticeBox
        data-notice={notice.id}
        role={notice.tone === "error" ? "alert" : "status"}
        tone={notice.tone}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 font-medium">{format.phrase(notice.title)}</p>
          {notice.lines.map((line) => (
            <p className="m-0" key={line.key}>{format.phrase(line)}</p>
          ))}
        </div>
      </NoticeBox>
      {notice.holdingWork
        ? (
          <p
            className="text-xs text-muted-foreground"
            data-result="holding-work"
          >
            {translate("installation.backups.notice.holding")}
          </p>
        )
        : null}
    </div>
  );
}

function Facts(
  props: InstallationBackupsScreenProps & {
    readonly status: BackupStatus;
    readonly notice: Notice;
  },
) {
  const { translate } = useI18n();
  const format = useFormatters();
  const { status, nowMs } = props;
  const lastGood = status.lastGoodBackupAt;
  const bannerNamesAge = props.notice.id === "protected";
  const next = props.schedule === null
    ? null
    : nextBackup(props.schedule, nowMs);
  const check = restoreCheckFact(props.drills.rows[0] ?? null);
  return (
    <div className="grid min-w-0 gap-4 md:grid-cols-3">
      <StatTile
        data-fact="last-good"
        detail={lastGood === null || bannerNamesAge
          ? undefined
          : format.ago(spanSince(lastGood, nowMs))}
        label={translate("installation.backups.facts.lastGood.label")}
        value={lastGood === null
          ? translate("installation.backups.facts.lastGood.value")
          : format.utc(lastGood)}
      />
      <StatTile
        data-fact="next"
        detail={next === null
          ? translate("installation.backups.facts.next.unknown")
          : next.kind === "off"
          ? (
            <ActionLink
              href={BACKUPS_SETTINGS_PATH}
              onActivate={() => props.onNavigate(BACKUPS_SETTINGS_PATH)}
            >
              {translate("installation.backups.facts.next.turnOn")}
            </ActionLink>
          )
          : translate("installation.backups.facts.next.in", {
            span: format.span(
              spanOfSeconds(
                Math.max(0, (Date.parse(next.iso) - nowMs) / 1000),
              ),
            ),
          })}
        label={translate("installation.backups.facts.next.label")}
        value={next === null
          ? translate("installation.backups.facts.next.value")
          : next.kind === "off"
          ? translate("installation.backups.facts.next.off")
          : format.utc(next.iso)}
      />
      <StatTile
        data-fact="restore-check"
        detail={check.kind === "never"
          ? (
            <ExternalLink href={BACKUPS_DRILL_GUIDE_HREF}>
              {translate("installation.backups.facts.check.guide")}
            </ExternalLink>
          )
          : translate("installation.backups.facts.check.detail", {
            time: format.utc(check.recordedAt),
            span: format.span(check.restoredIn),
          })}
        label={translate("installation.backups.facts.check.label")}
        value={check.kind === "never"
          ? translate("installation.backups.facts.check.never")
          : translate(
            check.passed
              ? "installation.backups.facts.check.passed"
              : "installation.backups.facts.check.failed",
          )}
      />
    </div>
  );
}

function MoreButton(
  { list, onMore, onRetry, name }: {
    readonly list: BackupsListState & { readonly rows: readonly unknown[] };
    readonly onMore: () => void;
    readonly onRetry: () => void;
    readonly name: string;
  },
) {
  const { translate } = useI18n();
  return (
    <>
      {list.state === "error" && list.rows.length > 0
        ? (
          <NoticeBox
            action={
              <BusyButton
                data-paged-retry={name}
                onClick={onMore}
                type="button"
                variant="outline"
              >
                {translate("core.actions.retry")}
              </BusyButton>
            }
            data-result={`${name}-more-failed`}
            role="alert"
            tone="error"
          >
            {translate("installation.backups.moreError")}
          </NoticeBox>
        )
        : null}
      {list.state === "error" && list.rows.length === 0
        ? (
          <NoticeBox
            action={
              <BusyButton onClick={onRetry} type="button" variant="outline">
                {translate("core.actions.retry")}
              </BusyButton>
            }
            data-result={`${name}-failed`}
            role="alert"
            tone="error"
          >
            {translate("installation.backups.listError")}
          </NoticeBox>
        )
        : null}
      {list.hasMore && !(list.state === "error" && list.rows.length > 0)
        ? (
          <div className="flex">
            <BusyButton
              busy={list.loadingMore}
              data-paged-more={name}
              onClick={onMore}
              type="button"
              variant="outline"
            >
              {translate("installation.backups.showOlder")}
            </BusyButton>
          </div>
        )
        : null}
    </>
  );
}

function RunList(props: InstallationBackupsScreenProps) {
  const { translate } = useI18n();
  const format = useFormatters();
  const phone = useShellViewport() === "phone";
  const { runs } = props;
  const taken = (run: BackupRun) => {
    const at = takenAt(run);
    const local = format.local(at);
    return (
      <span className="flex flex-col">
        <span>{format.utc(at)}</span>
        {local === null
          ? null
          : <span className="text-xs text-muted-foreground">{local}</span>}
      </span>
    );
  };
  const keptIn = (run: BackupRun) => {
    const key = keptInKey(run.locations);
    return key === null ? missing(run) : translate(key);
  };
  const missing = (run: BackupRun) =>
    translate(
      run.status === "failed"
        ? "installation.backups.list.notTaken"
        : "installation.backups.list.notFinished",
    );
  const sizeOfRun = (run: BackupRun) =>
    run.sizeBytes === null ? missing(run) : format.size(run.sizeBytes);
  const result = (run: BackupRun) => {
    const outcome = runResult(run);
    return (
      <span className="flex flex-col items-start gap-1">
        <ToneBadge tone={outcome.tone}>{translate(outcome.key)}</ToneBadge>
        {outcome.cause === null
          ? null
          : (
            <span className="text-xs text-muted-foreground">
              {format.phrase(outcome.cause)}
            </span>
          )}
      </span>
    );
  };
  if (runs.state === "ready" && runs.rows.length === 0) return null;
  return (
    <Panel
      data-section="backups"
      title={translate("installation.backups.list.title")}
    >
      {runs.state === "loading"
        ? (
          <LoadingArea>
            <SkeletonRows rows={2} />
          </LoadingArea>
        )
        : phone
        ? (
          <div className="flex flex-col">
            {runs.rows.map((run) => {
              const outcome = runResult(run);
              return (
                <StackedRow
                  data-run={run.id}
                  flush
                  key={run.id}
                  status={
                    <ToneBadge tone={outcome.tone}>
                      {translate(outcome.key)}
                    </ToneBadge>
                  }
                  title={format.utc(takenAt(run))}
                  titleLines="wrap"
                >
                  <p className="m-0 text-xs text-muted-foreground">
                    {[
                      translate(startedByKey(run)),
                      sizeOfRun(run),
                      keptIn(run),
                    ].filter((part, index, parts) =>
                      index === 0 || part !== parts[index - 1]
                    ).join(DETAIL_SEPARATOR)}
                  </p>
                  {outcome.cause === null
                    ? null
                    : (
                      <p className="m-0 text-xs text-muted-foreground">
                        {format.phrase(outcome.cause)}
                      </p>
                    )}
                </StackedRow>
              );
            })}
          </div>
        )
        : runs.rows.length === 0
        ? null
        : (
          <DataTable
            caption={translate("installation.backups.list.title")}
            captionHidden
            columns={[
              {
                id: "taken",
                header: translate("installation.backups.list.taken"),
                width: "24%",
                cell: taken,
              },
              {
                id: "by",
                header: translate("installation.backups.list.by"),
                width: "16%",
                cell: (run) => translate(startedByKey(run)),
              },
              {
                id: "size",
                header: translate("installation.backups.list.size"),
                width: "12%",
                cell: sizeOfRun,
              },
              {
                id: "kept",
                header: translate("installation.backups.list.kept"),
                width: "20%",
                cell: keptIn,
              },
              {
                id: "result",
                header: translate("installation.backups.list.result"),
                cell: result,
              },
            ]}
            getRowAttributes={(run) => ({ "data-run": run.id })}
            getRowKey={(run) => run.id}
            rows={[...runs.rows]}
            state="ready"
          />
        )}
      <MoreButton
        list={runs}
        name="backups"
        onMore={props.onMoreRuns}
        onRetry={props.onRetryRuns}
      />
    </Panel>
  );
}

function DrillList(props: InstallationBackupsScreenProps) {
  const { translate } = useI18n();
  const format = useFormatters();
  const phone = useShellViewport() === "phone";
  const { drills } = props;
  const outcome = (drill: BackupDrill) => {
    const result = drillResult(drill);
    return (
      <span className="flex flex-col items-start gap-1">
        <ToneBadge tone={result.passed ? "success" : "danger"}>
          {translate(
            result.passed
              ? "installation.backups.drills.passed"
              : "installation.backups.drills.failed",
          )}
        </ToneBadge>
        {result.cause === null
          ? null
          : (
            <span className="text-xs text-muted-foreground">
              {translate(result.cause)}
            </span>
          )}
        {result.fix === null
          ? null
          : (
            <span className="text-xs text-muted-foreground">
              {translate(result.fix)}
            </span>
          )}
        {result.failedChecks.length === 0
          ? null
          : (
            <span className="text-xs text-muted-foreground">
              {translate("installation.backups.drills.failedChecks", {
                checks: result.failedChecks.join(", "),
              })}
            </span>
          )}
      </span>
    );
  };
  const age = (drill: BackupDrill) =>
    drill.rpoSeconds === null
      ? "—"
      : translate("installation.backups.drills.age", {
        span: format.span(spanOfSeconds(drill.rpoSeconds)),
      });
  const restoredIn = (drill: BackupDrill) =>
    translate("installation.backups.drills.restoredIn", {
      span: format.span(spanOfSeconds(drill.rtoSeconds)),
    });
  return (
    <Panel
      action={
        <ExternalLink href={BACKUPS_DRILL_GUIDE_HREF}>
          {translate("installation.backups.drills.guide")}
        </ExternalLink>
      }
      data-section="restore-checks"
      title={translate("installation.backups.drills.title")}
    >
      {drills.state === "loading"
        ? (
          <LoadingArea>
            <SkeletonRows rows={1} />
          </LoadingArea>
        )
        : drills.rows.length === 0 && drills.state === "ready"
        ? (
          <Empty className="p-6 md:p-6" data-result="no-drills">
            <EmptyHeader>
              <h3 className="m-0 text-sm font-medium">
                {translate("installation.backups.drills.empty")}
              </h3>
              <EmptyDescription>
                {translate("installation.backups.drills.emptyBody")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )
        : phone
        ? (
          <div className="flex flex-col">
            {drills.rows.map((drill) => (
              <StackedRow
                data-drill={drill.id}
                flush
                key={drill.id}
                status={outcome(drill)}
                title={drill.backupName}
                titleLines="wrap"
              >
                <p className="m-0 text-xs text-muted-foreground">
                  {[
                    format.utc(drill.recordedAt),
                    age(drill),
                    restoredIn(drill),
                  ].join(DETAIL_SEPARATOR)}
                </p>
              </StackedRow>
            ))}
          </div>
        )
        : drills.rows.length === 0
        ? null
        : (
          <DataTable
            caption={translate("installation.backups.drills.title")}
            captionHidden
            columns={[
              {
                id: "backup",
                header: translate("installation.backups.drills.backup"),
                width: "22%",
                cell: (drill) => <DataText>{drill.backupName}</DataText>,
              },
              {
                id: "checked",
                header: translate("installation.backups.drills.checked"),
                width: "20%",
                cell: (drill) => format.utc(drill.recordedAt),
              },
              {
                id: "result",
                header: translate("installation.backups.drills.result"),
                cell: outcome,
              },
              {
                id: "age",
                header: translate("installation.backups.drills.ageHeader"),
                width: "16%",
                cell: age,
              },
              {
                id: "restoredIn",
                header: translate("installation.backups.drills.restoredHeader"),
                width: "14%",
                cell: restoredIn,
              },
            ]}
            getRowAttributes={(drill) => ({ "data-drill": drill.id })}
            getRowKey={(drill) => drill.id}
            rows={[...drills.rows]}
            state="ready"
          />
        )}
      <MoreButton
        list={drills}
        name="drills"
        onMore={props.onMoreDrills}
        onRetry={props.onRetryDrills}
      />
    </Panel>
  );
}

function SettingsCard(props: InstallationBackupsScreenProps) {
  const { translate } = useI18n();
  const format = useFormatters();
  const unavailable = translate("installation.backups.settings.unavailable");
  const { schedule, offsite, pointInTime } = props;
  return (
    <Panel
      data-section="settings"
      title={translate("installation.backups.settings.title")}
    >
      <DetailList>
        <DetailItem
          data-fact="schedule"
          title={translate("installation.backups.settings.schedule")}
        >
          {schedule === null
            ? unavailable
            : format.word(scheduleWords(schedule))}
        </DetailItem>
        <DetailItem
          data-fact="offsite"
          title={translate("installation.backups.settings.offsite")}
        >
          {offsite === null
            ? unavailable
            : translate(offsiteWords(offsite.configured))}
        </DetailItem>
        <DetailItem
          data-fact="pitr"
          title={translate("installation.backups.settings.pitr")}
        >
          {pointInTime === null ? unavailable : translate(
            pointInTimeWords(
              pointInTime.enabled,
              pointInTime.latestRestorableAt !== null,
            ),
          )}
        </DetailItem>
      </DetailList>
    </Panel>
  );
}

function ServiceCard(
  props: InstallationBackupsScreenProps & { readonly status: BackupStatus },
) {
  const { translate } = useI18n();
  const format = useFormatters();
  const { status, nowMs } = props;
  const heard = status.runnerLastUsedAt;
  const quiet = isQuiet(heard, nowMs);
  const span = heard === null ? null : spanSince(heard, nowMs);
  const state: { readonly label: MessageKey; readonly value: MessageKey } =
    heard === null
      ? {
        label: "installation.backups.service.state.waiting",
        value: "installation.backups.service.waiting",
      }
      : quiet
      ? {
        label: "installation.backups.service.state.quiet",
        value: "installation.backups.service.quiet",
      }
      : {
        label: "installation.backups.service.state.running",
        value: "installation.backups.service.running",
      };
  return (
    <Panel
      data-section="service"
      title={translate("installation.backups.service.title")}
    >
      <DetailList>
        <DetailItem data-fact="service" title={translate(state.label)}>
          {span === null ? translate(state.value) : translate(state.value, {
            ago: format.ago(span),
            span: format.span(span),
          })}
        </DetailItem>
      </DetailList>
    </Panel>
  );
}

function RestoringCard(props: InstallationBackupsScreenProps) {
  const { translate } = useI18n();
  return (
    <Panel
      data-section="restoring"
      title={translate("installation.backups.restoring.title")}
    >
      <p className="m-0 text-sm text-muted-foreground">
        {translate("installation.backups.restoring.body")}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <ExternalLink href={BACKUPS_RESTORE_GUIDE_HREF}>
          {translate("installation.backups.restoring.guide")}
        </ExternalLink>
        {props.restoreHeld
          ? (
            <ActionLink
              appearance="button"
              href={BACKUPS_RESTORE_PATH}
              onActivate={() => props.onNavigate(BACKUPS_RESTORE_PATH)}
            >
              {translate("installation.backups.restoring.finish")}
            </ActionLink>
          )
          : null}
      </div>
    </Panel>
  );
}
