import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SwitchField, CheckboxField } from "./settings-kit/toggle-field.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";
import { ConfirmDialog } from "./settings-kit/confirm-dialog.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import {
  Panel,
  Notice,
  DetailList,
  DetailItem,
} from "@/components/page-layout";
import { FormField, fieldDescription } from "@/components/form-field";
import { ToneBadge } from "@/components/tone-badge";
import { ProviderMark } from "@/components/provider-mark";
import { SettingsContent, PageHeader } from "@/components/ui/page-header";
import { formatDate } from "@bakery/i18n";
import type { MessageKey } from "@bakery/i18n";
import type {
  TelemetryDestination,
  TelemetryDestinationTestResult,
} from "../api/client.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { TestResult } from "./monitoring/TestResult.tsx";
import { ViewTabs } from "./monitoring/ViewTabs.tsx";
import {
  NOTICE_KEYS,
  type SaveNotice,
} from "./InstallationMonitoringScreen.tsx";
import {
  type DestinationDraft,
  type DestinationKind,
  type FieldIssues,
  formProblem,
  type KindField,
  type MeasurementInfo,
  type ProviderInfo,
  reenterNeeded,
  secretIsSaved,
  stateWords,
  unavailableFor,
} from "./monitoring/monitoring-display.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

export type MonitoringTest =
  | { readonly state: "sending" }
  | {
    readonly state: "done";
    readonly result: TelemetryDestinationTestResult;
  }
  | { readonly state: "failed"; readonly notice: SaveNotice }
  | null;

export type MonitoringDestinationScreenProps = {
  readonly state: "loading" | "error" | "notFound" | "ready";
  /** The kind of this destination, or the one being added. */
  readonly kind: DestinationKind | null;
  /** Who runs the backend it sends to, or null when the server no longer knows it. */
  readonly provider: ProviderInfo | null;
  /** The destination being edited; `null` while adding a new one. */
  readonly editing: TelemetryDestination | null;
  readonly measurements: readonly MeasurementInfo[];
  readonly draft: DestinationDraft | null;
  readonly issues: FieldIssues | null;
  readonly notice: SaveNotice | null;
  readonly test: MonitoringTest;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly togglePending: boolean;
  /** The remove confirmation is open. */
  readonly removing: boolean;
  readonly onChange: (draft: DestinationDraft) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly onTest: () => void;
  readonly onToggle: (enabled: boolean) => void;
  readonly onRemoveAsk: (open: boolean) => void;
  readonly onRemove: () => void;
  readonly onReload: () => void;
  readonly onRetry: () => void;
  readonly onBack: () => void;
};

/**
 * `/installation/monitoring/new` and `/installation/monitoring/{id}`: one
 * destination on its own page. The form is built from what the server lists
 * for its kind, so a new kind needs no change here; status and the test sit
 * beside it.
 */
export function MonitoringDestinationScreen(
  props: MonitoringDestinationScreenProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const viewport = useShellViewport();
  const { state, kind, editing, draft, issues } = props;
  const when = (iso: string) =>
    formatDate(new Date(iso), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });

  if (state === "notFound") {
    return (
      <SettingsEmpty
        headingLevel={1}
        description={translate(
          "installation.monitoring.destinationNotFound.body",
        )}
        title={translate("installation.monitoring.destinationNotFound.title")}
        action={
          <Button onClick={props.onBack} type="button" variant="outline">
            {translate("installation.monitoring.destinationNotFound.back")}
          </Button>
        }
      />
    );
  }
  if (state === "loading") {
    return (
      <SettingsContent data-page="installation-monitoring-destination">
        <LoadingArea page>
          <SkeletonRows rows={2} />
        </LoadingArea>
      </SettingsContent>
    );
  }
  if (state === "ready" && kind !== null && draft === null) {
    // The query is ready and the draft follows on the next effect: the form's
    // skeleton shows, not an error that flashes before the form.
    return (
      <SettingsContent data-page="installation-monitoring-destination">
        <SkeletonRows rows={2} />
      </SettingsContent>
    );
  }
  if (state === "error" || kind === null || draft === null) {
    return (
      <SettingsContent data-page="installation-monitoring-destination">
        <LoadFailed
          headingLevel={1}
          action={
            <Button onClick={props.onRetry} type="button" variant="outline">
              {translate("installation.monitoring.retry")}
            </Button>
          }
          title={translate("installation.monitoring.destinationError")}
        />
      </SettingsContent>
    );
  }

  const problem = formProblem(editing, kind, draft);
  const again = reenterNeeded(editing, kind, draft);
  // A new destination has nothing to test until its required settings are in.
  // Below the two-column width a new destination is filled, tested, then
  // saved: its Test card sits above the save row, not before an empty form.
  const testBelowForm = editing === null && viewport !== "desktop";
  const providerName = props.provider?.name ?? kind.label;
  const providerKey = props.provider?.key ?? kind.kind;
  const missingValues = editing === null &&
    kind.fields.some((field) =>
      field.required && (draft.values[field.name] ?? "").trim() === ""
    );
  // The test waits for the connection fields: on a new destination until the
  // required ones are filled, on a saved one until a moved address has its
  // sign-in value typed again.
  const savedSecret = kind.fields.find((field) =>
    field.secret && editing?.secretFieldsSet.includes(field.name) &&
    !draft.touchedSecrets.includes(field.name)
  );
  const needsSecret = !missingValues && again && problem === "reenter";
  const needsValues = missingValues || needsSecret;
  const words = editing === null ? null : stateWords(editing.state);

  const fieldInput = (field: KindField) => {
    const saved = secretIsSaved(editing, field, draft) && !again;
    const message = issues?.values[field.name];
    const help = field.secret && again &&
        editing?.secretFieldsSet.includes(field.name)
      ? translate("installation.monitoring.form.reenter")
      : field.help;
    const id = `monitoring-field-${field.name}`;
    return (
      <FormField
        error={message}
        hint={saved ? undefined : help}
        htmlFor={id}
        key={field.name}
        label={field.label}
      >
        {saved
          ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch">
              <p className="m-0 break-words text-sm text-foreground">
                {translate("installation.monitoring.form.savedSecret", {
                  date: editing?.credentialUpdatedAt === null ||
                      editing?.credentialUpdatedAt === undefined
                    ? ""
                    : formatDate(
                      new Date(editing.credentialUpdatedAt),
                      locale,
                      {
                        dateStyle: "medium",
                        timeZone,
                      },
                    ),
                })}
              </p>
              <Button
                onClick={() =>
                  props.onChange({
                    ...draft,
                    touchedSecrets: [...draft.touchedSecrets, field.name],
                  })}
                type="button"
                variant="outline"
              >
                {translate("installation.monitoring.form.replace")}
              </Button>
              <Button
                onClick={() =>
                  props.onChange({
                    ...draft,
                    values: { ...draft.values, [field.name]: "" },
                    touchedSecrets: [...draft.touchedSecrets, field.name],
                  })}
                aria-label={translate(
                  "installation.monitoring.form.removeSecretNamed",
                  { field: field.label },
                )}
                type="button"
                variant="outline"
              >
                {translate("installation.monitoring.form.removeSecret")}
              </Button>
            </div>
          )
          : field.secret
          ? (
            <SecretInput
              aria-describedby={fieldDescription(
                id,
                message,
                saved ? undefined : help,
              )}
              autoComplete="new-password"
              id={id}
              invalid={message !== undefined}
              name={field.name}
              onValueChange={(value) =>
                props.onChange({
                  ...draft,
                  values: { ...draft.values, [field.name]: value },
                  touchedSecrets: draft.touchedSecrets.includes(field.name)
                    ? draft.touchedSecrets
                    : [...draft.touchedSecrets, field.name],
                })}
              revealLabels={{
                hide: translate("installation.monitoring.form.hide"),
                show: translate("installation.monitoring.form.show"),
              }}
              value={draft.values[field.name] ?? ""}
            />
          )
          : (
            <Input
              aria-describedby={fieldDescription(
                id,
                message,
                saved ? undefined : help,
              )}
              autoComplete="off"
              id={id}
              aria-invalid={message !== undefined || undefined}
              name={field.name}
              onChange={({ currentTarget: { value } }) =>
                props.onChange({
                  ...draft,
                  values: { ...draft.values, [field.name]: value },
                })}
              type="text"
              value={draft.values[field.name] ?? ""}
              className="pointer-coarse:h-11"
            />
          )}
      </FormField>
    );
  };
  const toggleMeasurement = (id: string, on: boolean) =>
    props.onChange({
      ...draft,
      measurements: on
        ? [...draft.measurements, id]
        : draft.measurements.filter((item) => item !== id),
    });

  const testSection = (
    <Panel title={translate("installation.monitoring.test.heading")}>
      <p className="m-0 break-words text-sm text-muted-foreground">
        {translate("installation.monitoring.test.line")}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
        <Button
          disabled={props.test?.state === "sending" || needsValues}
          onClick={props.onTest}
          type="button"
          variant="outline"
        >
          {translate(
            props.test?.state === "sending"
              ? "installation.monitoring.test.sending"
              : "installation.monitoring.test.button",
          )}
        </Button>
      </div>
      {needsValues
        ? (
          <p className="m-0 break-words text-sm text-muted-foreground">
            {missingValues
              ? translate("installation.monitoring.test.needsValues")
              : translate("installation.monitoring.test.needsSecret", {
                field: (savedSecret?.label ?? "").toLocaleLowerCase(locale),
              })}
          </p>
        )
        : null}
      {/* One live region stays mounted, so a result of either kind is announced. */}
      <div aria-live="polite" role="status">
        <TestResult
          notices={TEST_NOTICE}
          test={props.test}
          words={DESTINATION_TEST_WORDS}
        />
      </div>
    </Panel>
  );

  const measurementList = (
    <>
      {props.measurements.map((info) => {
        const reason = unavailableFor(kind, info);
        return (
          <div className="flex min-w-0 flex-col gap-0" key={info.kind}>
            <CheckboxField
              checked={draft.measurements.includes(info.kind)}
              disabled={reason !== null}
              onCheckedChange={(checked) =>
                toggleMeasurement(info.kind, checked)}
            >
              {info.label}
            </CheckboxField>
            <p className="m-0 break-words text-sm text-muted-foreground">
              {reason === null || reason === "" ? info.help : reason}
            </p>
          </div>
        );
      })}
      {issues?.measurements !== undefined
        ? (
          <Notice tone="error">
            {issues.measurements}
          </Notice>
        )
        : null}
    </>
  );
  const chosenNames = props.measurements
    .filter((info) => draft.measurements.includes(info.kind))
    .map((info) => info.label)
    .join(", ");
  const measurementsSection = (
    <Panel title={translate("installation.monitoring.form.measurements")}>
      {editing === null
        ? (
          <WhatToSend
            changeLabel={translate("installation.monitoring.form.change")}
            summary={translate("installation.monitoring.form.whatToSend", {
              names: chosenNames === ""
                ? translate("installation.monitoring.form.nothingChosen")
                : chosenNames,
            })}
          >
            {measurementList}
          </WhatToSend>
        )
        : measurementList}
    </Panel>
  );
  const plainFields = kind.fields.filter((field) => !field.secret);
  const secretFields = kind.fields.filter((field) => field.secret);
  const connectionSection = (
    <Panel title={translate("installation.monitoring.form.connection")}>
      <FormField
        error={issues?.name ??
          (props.notice === "nameTaken"
            ? translate("installation.monitoring.notice.nameTaken")
            : undefined)}
        hint={translate("installation.monitoring.form.nameHelp")}
        htmlFor="monitoring-name"
        label={translate("installation.monitoring.form.name")}
      >
        <Input
          aria-describedby={fieldDescription(
            "monitoring-name",
            issues?.name ??
              (props.notice === "nameTaken"
                ? translate("installation.monitoring.notice.nameTaken")
                : undefined),
            translate("installation.monitoring.form.nameHelp"),
          )}
          autoComplete="off"
          id="monitoring-name"
          aria-invalid={issues?.name !== undefined || undefined}
          name="name"
          onChange={({ currentTarget: { value } }) =>
            props.onChange({ ...draft, name: value })}
          type="text"
          value={draft.name}
          className="pointer-coarse:h-11"
        />
      </FormField>
      {plainFields.map(fieldInput)}
    </Panel>
  );
  const secretSection = secretFields.length === 0
    ? null
    : (
      <Panel title={translate("installation.monitoring.form.secret")}>
        {secretFields.map(fieldInput)}
      </Panel>
    );
  const actions = (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch"
      data-form-actions
    >
      <BusyButton
        disabled={problem !== null}
        busy={props.saving}
        onClick={props.onSave}
        type="button"
      >
        {translate(
          editing === null
            ? "installation.monitoring.form.saveAdd"
            : "installation.monitoring.form.save",
        )}
      </BusyButton>
      <Button onClick={props.onCancel} type="button" variant="ghost">
        {translate("installation.monitoring.form.cancel")}
      </Button>
    </div>
  );
  const removeSection = editing === null
    ? null
    : (
      <Panel title={translate("installation.monitoring.form.removeHeading")}>
        <p className="m-0 break-words text-sm text-muted-foreground">
          {translate("installation.monitoring.remove.body")}
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
          <Button
            onClick={() => props.onRemoveAsk(true)}
            type="button"
            variant="destructive"
          >
            {translate("installation.monitoring.form.remove")}
          </Button>
        </div>
      </Panel>
    );
  const statusSection = editing === null
    ? null
    : (
      <Panel title={translate("installation.monitoring.status.heading")}>
        {editing.lastAcceptedAt === null && editing.lastAnswerReason === null &&
            editing.dropped === 0
          ? (
            <p className="m-0 break-words text-sm text-muted-foreground">
              {translate("installation.monitoring.status.empty")}
            </p>
          )
          : (
            <DetailList>
              <DetailItem
                title={translate("installation.monitoring.column.lastSent")}
              >
                {editing.lastAcceptedAt === null
                  ? translate("installation.monitoring.status.never")
                  : when(editing.lastAcceptedAt)}
              </DetailItem>
              <DetailItem
                title={translate("installation.monitoring.status.answer")}
              >
                {editing.lastAnswerReason ??
                  translate("installation.monitoring.status.noAnswer")}
              </DetailItem>
              <DetailItem
                title={translate("installation.monitoring.column.dropped")}
              >
                {editing.dropped === 0
                  ? "0"
                  : editing.droppedSince === null
                  ? translate(
                    "installation.monitoring.status.droppedCount",
                    {
                      count: editing.dropped,
                    },
                  )
                  : translate("installation.monitoring.status.dropped", {
                    count: editing.dropped,
                    since: when(editing.droppedSince),
                  })}
              </DetailItem>
            </DetailList>
          )}
      </Panel>
    );
  return (
    <SettingsContent data-page="installation-monitoring-destination">
      <PageHeader
        subtitle={editing === null ? undefined : (
          <>
            {words === null
              ? null
              : <ToneBadge tone={words.tone}>{translate(words.key)}</ToneBadge>}
            <span>
              {translate("installation.monitoring.kindLine", {
                kind: providerName,
              })}
            </span>
          </>
        )}
        summary={editing === null ? undefined : (
          <SwitchField
            checked={editing.enabled}
            disabled={props.togglePending}
            onCheckedChange={(checked) => props.onToggle(checked)}
            pending={props.togglePending}
          >
            {translate("installation.monitoring.sendingLabel")}
          </SwitchField>
        )}
        title={
          <>
            <ProviderMark
              name={providerName}
              provider={providerKey}
              className="size-8"
            />
            {editing === null
              ? translate("installation.monitoring.form.addTitle", {
                kind: providerName,
              })
              : editing.name}
          </>
        }
        variant="split"
      />
      {editing?.state === "failing"
        ? (
          <Notice tone="error">
            <strong>
              {translate("installation.monitoring.failing.title", {
                name: editing.name,
              })}
            </strong>{" "}
            {editing.lastAnswerReason ?? ""}{" "}
            {translate("installation.monitoring.failing.notAffected")}
          </Notice>
        )
        : null}
      {props.notice !== null
        ? (
          <Notice
            action={props.notice === "conflict"
              ? (
                <Button
                  onClick={props.onReload}
                  type="button"
                  variant="outline"
                >
                  {translate("installation.monitoring.notice.reload")}
                </Button>
              )
              : undefined}
            tone="error"
          >
            {translate(NOTICE_KEYS[props.notice])}
          </Notice>
        )
        : null}
      {editing === null
        ? (
          <div className="flex min-w-0 flex-wrap items-center gap-6 flex-col items-stretch lg:flex-row lg:flex-nowrap lg:items-start [&>*]:min-w-0 [&>*]:lg:flex-1">
            <div className="flex min-w-0 flex-col gap-6">
              {connectionSection}
              {secretSection}
              {measurementsSection}
              {actions}
              {testBelowForm ? testSection : null}
            </div>
            {testBelowForm
              ? null
              : <div className="flex min-w-0 flex-col gap-6">{testSection}
              </div>}
          </div>
        )
        : (
          <ViewTabs
            failing={editing.state === "failing"}
            label={translate("installation.monitoring.tabs.label")}
            tabs={[
              {
                id: "settings",
                label: translate(
                  props.dirty
                    ? "installation.monitoring.tabs.settingsUnsaved"
                    : "installation.monitoring.tabs.settings",
                ),
                content: (
                  <div className="flex min-w-0 flex-col gap-6">
                    {connectionSection}
                    {secretSection}
                    {measurementsSection}
                    {actions}
                    {removeSection}
                  </div>
                ),
              },
              {
                id: "test",
                label: translate("installation.monitoring.tabs.test"),
                content: (
                  <div className="flex min-w-0 flex-col gap-6">
                    {statusSection}
                    {testSection}
                  </div>
                ),
              },
            ]}
          />
        )}
      <ConfirmDialog
        cancelAction={
          <Button
            onClick={() => props.onRemoveAsk(false)}
            type="button"
            variant="outline"
          >
            {translate("installation.monitoring.remove.cancel")}
          </Button>
        }
        confirmAction={
          <BusyButton
            disabled={props.togglePending}
            busy={props.togglePending}
            onClick={props.onRemove}
            type="button"
          >
            {translate("installation.monitoring.remove.confirm")}
          </BusyButton>
        }
        onOpenChange={(open) => {
          if (!open) props.onRemoveAsk(false);
        }}
        open={props.removing}
        title={translate("installation.monitoring.remove.title", {
          name: editing?.name ?? "",
        })}
      >
        {translate("installation.monitoring.remove.body")}
      </ConfirmDialog>
    </SettingsContent>
  );
}

const TEST_NOTICE: Readonly<Record<SaveNotice, MessageKey>> = NOTICE_KEYS;

const DESTINATION_TEST_WORDS = {
  passed: "installation.monitoring.test.passed",
  passedBody: "installation.monitoring.test.passedBody",
  failed: "installation.monitoring.test.failed",
  took: "installation.monitoring.test.took",
} as const satisfies Record<string, MessageKey>;

function WhatToSend(
  { summary, changeLabel, children }: {
    readonly summary: string;
    readonly changeLabel: string;
    readonly children: ReactNode;
  },
) {
  const [open, setOpen] = useState(false);
  if (open) return <>{children}</>;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
      <p className="m-0 break-words text-sm text-foreground">{summary}</p>
      <Button onClick={() => setOpen(true)} type="button" variant="outline">
        {changeLabel}
      </Button>
    </div>
  );
}
