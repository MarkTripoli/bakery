import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { fieldDescription, FormField } from "@/components/form-field";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { UsageBar } from "./settings-kit/usage-bar.tsx";
import type { MessageKey } from "@bakery/i18n";
import type { StorageSettings } from "../api/client.ts";
import { ORGANIZATIONS_PATH } from "../app/auth-paths.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  DEFAULTED_FIELDS,
  FIELD_RULES,
  type FieldProblem,
  fieldText,
  PAUSED_SHARE,
  sizeWords,
  STORAGE_FIELDS,
  type StorageDraft,
  type StorageField,
  usedShare,
  WARNING_SHARE,
} from "./storage/storage-display.ts";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { LoadingArea, useOffline } from "../shell/offline-read.tsx";
export const storageFieldId = (field: StorageField): string =>
  `organization-storage-${field}`;

const LABEL: Readonly<Record<StorageField, MessageKey>> = {
  organizationQuotaBytes: "organizationStorage.field.organization.label",
  projectQuotaBytes: "organizationStorage.field.project.label",
  personalQuotaBytes: "organizationStorage.field.personal.label",
  maxFileBytes: "organizationStorage.field.file.label",
  stepWriteBytes: "organizationStorage.field.stepBytes.label",
  stepWriteFiles: "organizationStorage.field.stepFiles.label",
  workingVersionsKept: "organizationStorage.field.versions.label",
  trashRetentionDays: "organizationStorage.field.trash.label",
  scratchRetentionDays: "organizationStorage.field.scratch.label",
};
const HELP: Readonly<Record<StorageField, MessageKey>> = {
  organizationQuotaBytes: "organizationStorage.field.organization.help",
  projectQuotaBytes: "organizationStorage.field.project.help",
  personalQuotaBytes: "organizationStorage.field.personal.help",
  maxFileBytes: "organizationStorage.field.file.help",
  stepWriteBytes: "organizationStorage.field.stepBytes.help",
  stepWriteFiles: "organizationStorage.field.stepFiles.help",
  workingVersionsKept: "organizationStorage.field.versions.help",
  trashRetentionDays: "organizationStorage.field.trash.help",
  scratchRetentionDays: "organizationStorage.field.scratch.help",
};
const LIMITS: readonly StorageField[] = STORAGE_FIELDS.slice(0, 4);
const AGENT: readonly StorageField[] = STORAGE_FIELDS.slice(4, 6);
const KEPT: readonly StorageField[] = STORAGE_FIELDS.slice(6);

export type OrganizationStorageScreenProps = {
  readonly async: SecurityAsyncKind | null;
  readonly organizationName: string;
  readonly canEdit: boolean;
  readonly settings: StorageSettings | null;
  readonly draft: StorageDraft;
  readonly problems: Readonly<Partial<Record<StorageField, FieldProblem>>>;
  readonly belowStored: boolean;
  readonly conflict: boolean;
  readonly saved: boolean;
  readonly saveFailed: boolean;
  readonly pending: boolean;
  readonly unchanged: boolean;
  readonly onDraftChange: (field: StorageField, value: string) => void;
  readonly onFieldBlur: (field: StorageField) => void;
  readonly onSave: () => void;
  readonly onReset: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function OrganizationStorageScreen(
  props: OrganizationStorageScreenProps,
) {
  const { translate } = useI18n();
  const { async, organizationName, settings } = props;
  const offline = useOffline();
  const lineSaysOffline = offline && settings === null && async === "offline";
  const kind = lineSaysOffline ? null : async;
  const boundary = (
    <SecurityAsyncBoundary
      framed
      emptyAction={
        <RouterLink to={ORGANIZATIONS_PATH}>
          {translate("core.actions.switchOrganization")}
        </RouterLink>
      }
      emptyDescription={translate("organizationStorage.empty.description")}
      emptyTitle={translate("organizationStorage.empty.title")}
      kind={kind}
      onRefresh={props.onRefresh}
      onReload={props.onReload}
      onRetry={props.onRetry}
    >
      {settings === null
        ? (
          <LoadingArea page>
            <Skeleton className="h-12 w-full" />
          </LoadingArea>
        )
        : (
          <>
            <UsedNow settings={settings} />
            {props.canEdit
              ? <EditForm {...props} settings={settings} />
              : <ReadOnly settings={settings} />}
          </>
        )}
    </SecurityAsyncBoundary>
  );
  return (
    <PageFrame
      data-page="organization-storage"
      data-testid="organization-storage"
    >
      <PageTitle
        subtitle={organizationName === ""
          ? translate("organizationStorage.description")
          : `${organizationName} · ${
            translate("organizationStorage.description")
          }`}
        title={translate("organizationStorage.title")}
      />
      {boundary}
    </PageFrame>
  );
}

function UsedNow({ settings }: { readonly settings: StorageSettings }) {
  const { translate, locale } = useI18n();
  const size = (bytes: number) => {
    const words = sizeWords(bytes, locale);
    return translate(words.key, { value: words.value });
  };
  const reading = translate("organizationStorage.used.reading", {
    used: size(settings.organizationUsedBytes),
    limit: size(settings.organizationQuotaBytes),
  });
  const state = settings.organizationQuotaState;
  const percent = Math.round(usedShare(settings) * 100);
  return (
    <Panel
      data-testid="storage-used"
      title={translate("organizationStorage.used.heading")}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="m-0 text-xl font-semibold tracking-tight text-foreground">
          {reading}
        </h3>
        <ToneBadge
          tone={state === "ok"
            ? "success"
            : state === "warning"
            ? "warning"
            : "danger"}
        >
          {translate(`organizationStorage.state.${state}` as MessageKey)}
        </ToneBadge>
      </div>
      <UsageBar
        label={translate("organizationStorage.meter.label")}
        limit={settings.organizationQuotaBytes}
        marks={[WARNING_SHARE, PAUSED_SHARE]}
        state={state}
        value={settings.organizationUsedBytes}
        valueText={translate("organizationStorage.meter.value", {
          reading,
          percent,
        })}
      />
      <DescriptionList>
        <DescriptionItem
          description={translate("organizationStorage.meter.marks", {
            warning: Math.round(WARNING_SHARE * 100),
            paused: Math.round(PAUSED_SHARE * 100),
          })}
          title={translate("organizationStorage.meter.marksTitle")}
        />
        <DescriptionItem
          description={translate("organizationStorage.meter.counts")}
          title={translate("organizationStorage.meter.countsTitle")}
        />
      </DescriptionList>
    </Panel>
  );
}

function unitWord(
  field: StorageField,
  translate: ReturnType<typeof useI18n>["translate"],
): string {
  const unit = FIELD_RULES[field].unit;
  return unit === "gigabytes"
    ? translate("organizationStorage.unit.gb")
    : unit === "megabytes"
    ? translate("organizationStorage.unit.mb")
    : field === "stepWriteFiles"
    ? translate("organizationStorage.unit.filesWord")
    : field === "workingVersionsKept"
    ? translate("organizationStorage.unit.versionsWord")
    : translate("organizationStorage.unit.daysWord");
}

function valueWords(
  field: StorageField,
  settings: StorageSettings,
  translate: ReturnType<typeof useI18n>["translate"],
  locale: string,
): string {
  const text = fieldText(field, settings[field]);
  if (FIELD_RULES[field].unit === "megabytes") {
    const words = sizeWords(settings[field], locale);
    return translate(words.key, { value: words.value });
  }
  if (FIELD_RULES[field].unit === "gigabytes") {
    return translate("organizationStorage.unit.gigabytes", { value: text });
  }
  return translate(
    field === "workingVersionsKept"
      ? "organizationStorage.unit.versions"
      : field === "stepWriteFiles"
      ? "organizationStorage.unit.files"
      : "organizationStorage.unit.days",
    { value: Number(text) },
  );
}

function ReadOnly({ settings }: { readonly settings: StorageSettings }) {
  const { translate, locale } = useI18n();
  const rows = (fields: readonly StorageField[]) => (
    <DescriptionList>
      {fields.map((field) => (
        <DescriptionItem
          description={valueWords(field, settings, translate, locale)}
          key={field}
          title={translate(LABEL[field])}
        />
      ))}
    </DescriptionList>
  );
  return (
    <>
      <Panel
        data-testid="storage-limits-readonly"
        title={translate("organizationStorage.limits.heading")}
      >
        {rows(LIMITS)}
      </Panel>
      <Panel
        description={translate("organizationStorage.agent.description")}
        title={translate("organizationStorage.agent.heading")}
      >
        {rows(AGENT)}
      </Panel>
      <Panel title={translate("organizationStorage.kept.heading")}>
        {rows(KEPT)}
      </Panel>
      <p className="m-0 text-sm text-muted-foreground">
        {translate("organizationStorage.readOnly")}
      </p>
    </>
  );
}

function EditForm(
  props: OrganizationStorageScreenProps & {
    readonly settings: StorageSettings;
  },
) {
  const { translate, locale } = useI18n();
  const { async, draft, problems, settings } = props;
  const range = (field: StorageField) => ({
    min: FIELD_RULES[field].min.toLocaleString(locale),
    max: FIELD_RULES[field].max.toLocaleString(locale),
  });
  const message = (field: StorageField) => {
    const problem = problems[field];
    if (problem === undefined) return undefined;
    if (DEFAULTED_FIELDS.includes(field)) {
      return translate(
        problem === "tooLarge"
          ? "organizationStorage.error.range"
          : "organizationStorage.error.positive",
        range(field),
      );
    }
    return problem === "tooLarge" && field === "maxFileBytes"
      ? translate("organizationStorage.error.largestFile", range(field))
      : translate("organizationStorage.error.whole", range(field));
  };
  const field = (name: StorageField) => {
    const error = message(name);
    const warn = name === "organizationQuotaBytes" && props.belowStored &&
      error === undefined;
    const words = sizeWords(settings.organizationUsedBytes, locale);
    const hint = translate(HELP[name]);
    return (
      <div className="flex min-w-0 flex-col gap-2" key={name}>
        <FormField
          error={error}
          hint={hint}
          htmlFor={storageFieldId(name)}
          label={translate(LABEL[name])}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Input
              aria-describedby={fieldDescription(
                storageFieldId(name),
                error,
                hint,
              )}
              aria-invalid={error !== undefined || undefined}
              autoComplete="off"
              className="max-w-48"
              disabled={isDisconnected(async)}
              id={storageFieldId(name)}
              inputMode="numeric"
              name={name}
              onBlur={() => props.onFieldBlur(name)}
              onChange={(event) =>
                props.onDraftChange(name, event.currentTarget.value)}
              placeholder={DEFAULTED_FIELDS.includes(name)
                ? translate("organizationStorage.field.defaultPlaceholder")
                : undefined}
              type="text"
              value={draft[name]}
            />
            <span className="text-sm text-muted-foreground">
              {unitWord(name, translate)}
            </span>
          </div>
        </FormField>
        {warn
          ? (
            <Notice tone="warning">
              {translate("organizationStorage.belowStored", {
                used: translate(words.key, { value: words.value }),
              })}
            </Notice>
          )
          : null}
      </div>
    );
  };
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave();
      }}
    >
      <div className="flex flex-col gap-6">
        <Panel title={translate("organizationStorage.limits.heading")}>
          {LIMITS.map(field)}
        </Panel>
        <Panel
          description={translate("organizationStorage.agent.description")}
          title={translate("organizationStorage.agent.heading")}
        >
          {AGENT.map(field)}
        </Panel>
        <Panel title={translate("organizationStorage.kept.heading")}>
          {KEPT.map(field)}
        </Panel>
        {props.conflict
          ? (
            <Notice
              action={
                <Button
                  onClick={props.onReload}
                  type="button"
                  variant="outline"
                >
                  {translate("organizationStorage.reload")}
                </Button>
              }
              tone="error"
            >
              {translate("organizationStorage.conflict")}
            </Notice>
          )
          : null}
        {props.saved
          ? (
            <Notice tone="success">
              {translate("organizationStorage.saved")}
            </Notice>
          )
          : null}
        {props.saveFailed
          ? (
            <Notice tone="error">
              {translate("organizationStorage.saveError")}
            </Notice>
          )
          : null}
        <p className="m-0 text-sm text-muted-foreground">
          {translate("organizationStorage.appliesNext")}
        </p>
        <div
          className="flex flex-wrap items-center justify-end gap-2"
          data-form-actions
        >
          <Button
            disabled={isDisconnected(async) || props.pending}
            onClick={props.onReset}
            type="button"
            variant="ghost"
          >
            {translate("organizationStorage.reset")}
          </Button>
          <BusyButton
            disabled={isDisconnected(async) || props.unchanged}
            busy={props.pending}
            type="submit"
          >
            {translate(
              props.pending
                ? "auth.common.pendingAction"
                : "organizationStorage.save",
            )}
          </BusyButton>
        </div>
      </div>
    </form>
  );
}
