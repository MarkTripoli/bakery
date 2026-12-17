import { type FormEvent, useId } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { FormField, fieldDescription } from "@/components/form-field";
import { NothingHereState } from "@/components/states";
import {
  DetailItem,
  DetailList,
  SkillPanel,
} from "@/components/skills/skill-layout";
import { ArtifactNotice } from "../pages/ArtifactPublish.tsx";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";

/** What the administrator typed. Credentials are never filled from the server. */
export type SkillStorageValues = {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
};

export const EMPTY_SKILL_STORAGE: SkillStorageValues = {
  accountId: "",
  bucket: "",
  accessKeyId: "",
  secretAccessKey: "",
};

/** The saved settings as the section shows them; never a credential. */
export type SkillStorageSaved = {
  readonly backend: "filesystem" | "r2";
  readonly configured: boolean;
  readonly accountId: string | null;
  readonly bucket: string | null;
  readonly credentialRevision: number | null;
  readonly credentialUpdatedAt: string | null;
};

export type SkillStorageView = "loading" | "error" | "forbidden" | "ready";

/** Fixed probe outcomes the verification endpoint can answer. */
export type SkillStorageOutcome =
  | "verified"
  | "not_configured"
  | "credentials_rejected"
  | "access_denied"
  | "bucket_not_found"
  | "endpoint_unreachable"
  | "integrity_failed"
  | "provider_error";

/** The seven outcomes that can refuse a credential rotation before saving. */
export type SkillStorageProbeRefusal = Exclude<SkillStorageOutcome, "verified">;

/** The outcome of the last save; every failure saved nothing. */
export type SkillStorageSaveStatus =
  | `probe:${SkillStorageProbeRefusal}`
  | "idle"
  | "saving"
  | "saved"
  | "stale"
  | "malformed"
  | "rejected"
  | "backendActive"
  | "unavailable"
  | "failed";

export type SkillStorageVerifyStatus =
  | { readonly state: "idle" }
  | { readonly state: "verifying" }
  | { readonly state: "failed" }
  | { readonly state: "done"; readonly outcome: SkillStorageOutcome };

export type SkillStorageSectionProps = {
  readonly view: SkillStorageView;
  readonly saved: SkillStorageSaved | null;
  readonly values: SkillStorageValues;
  readonly status: SkillStorageSaveStatus;
  readonly verification: SkillStorageVerifyStatus;
  readonly onChange: (field: keyof SkillStorageValues, value: string) => void;
  readonly onSubmit: () => void;
  readonly onVerify: () => void;
  readonly onReload: () => void;
};

const SAVE_COPY: Readonly<
  Record<
    Exclude<
      SkillStorageSaveStatus,
      "idle" | "saving" | `probe:${SkillStorageProbeRefusal}`
    >,
    { readonly tone: "success" | "error"; readonly body: MessageKey }
  >
> = {
  saved: { tone: "success", body: "settings.storage.saved" },
  stale: { tone: "error", body: "settings.storage.stale" },
  malformed: { tone: "error", body: "settings.storage.malformed" },
  rejected: { tone: "error", body: "settings.storage.rejected" },
  backendActive: { tone: "error", body: "settings.storage.backendActive" },
  unavailable: { tone: "error", body: "settings.storage.unavailable" },
  failed: { tone: "error", body: "settings.storage.failed" },
};

const OUTCOME_COPY: Readonly<Record<SkillStorageOutcome, MessageKey>> = {
  verified: "settings.storage.verify.verified",
  not_configured: "settings.storage.verify.not_configured",
  credentials_rejected: "settings.storage.verify.credentials_rejected",
  access_denied: "settings.storage.verify.access_denied",
  bucket_not_found: "settings.storage.verify.bucket_not_found",
  endpoint_unreachable: "settings.storage.verify.endpoint_unreachable",
  integrity_failed: "settings.storage.verify.integrity_failed",
  provider_error: "settings.storage.verify.provider_error",
};

/** Contract bounds (SkillStorageSettingsPut); the server enforces the same. */
export const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/;
export const BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const ACCESS_KEY_ID_MAX = 256;
const SECRET_ACCESS_KEY_MAX = 1024;

/** True when a pasted credential has no whitespace or control characters. */
function credentialText(value: string): boolean {
  return !Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 32 || code === 127;
  });
}

/**
 * Whether the form may be submitted: a valid account and bucket, and either
 * both credential fields (a new or replacement pair) or neither (keep the
 * stored pair, only possible once credentials are stored).
 */
export function skillStorageReady(
  values: SkillStorageValues,
  credentialsStored: boolean,
): boolean {
  if (!ACCOUNT_ID_PATTERN.test(values.accountId)) return false;
  if (!BUCKET_PATTERN.test(values.bucket)) return false;
  const { accessKeyId, secretAccessKey } = values;
  if (accessKeyId === "" && secretAccessKey === "") return credentialsStored;
  return accessKeyId !== "" && secretAccessKey !== "" &&
    accessKeyId.length <= ACCESS_KEY_ID_MAX &&
    secretAccessKey.length <= SECRET_ACCESS_KEY_MAX &&
    credentialText(accessKeyId) && credentialText(secretAccessKey);
}

/**
 * The "Object storage" section of the installation Integrations page. The
 * secret inputs are write-only: they start empty, never receive a stored
 * value, and the page clears them before every request. Stored credentials are
 * described by their revision and save date only.
 */
export function SkillStorageSection(
  {
    view,
    saved,
    values,
    status,
    verification,
    onChange,
    onSubmit,
    onVerify,
    onReload,
  }: SkillStorageSectionProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const ids = {
    accountId: useId(),
    bucket: useId(),
    accessKeyId: useId(),
    secretAccessKey: useId(),
  };
  const saving = status === "saving";
  const verifying = verification.state === "verifying";
  const locked = saved?.backend === "r2";
  const credentialsStored = saved?.configured === true;
  const accountInvalid = values.accountId !== "" &&
    !ACCOUNT_ID_PATTERN.test(values.accountId);
  const bucketInvalid = values.bucket !== "" &&
    !BUCKET_PATTERN.test(values.bucket);
  const half = (values.accessKeyId === "") !== (values.secretAccessKey === "");
  const accessTooLong = values.accessKeyId.length > ACCESS_KEY_ID_MAX;
  const secretTooLong = values.secretAccessKey.length > SECRET_ACCESS_KEY_MAX;
  const ready = skillStorageReady(values, credentialsStored);
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone })
        .format(new Date(value))
      : "";
  const outcome = status === "idle" || status === "saving"
    ? null
    : status.startsWith("probe:")
    ? {
      tone: "error" as const,
      body: OUTCOME_COPY[status.slice("probe:".length) as SkillStorageOutcome],
    }
    : SAVE_COPY[status as keyof typeof SAVE_COPY];
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (ready && !saving) onSubmit();
  };
  const reveal = {
    show: translate("settings.storage.show"),
    hide: translate("settings.storage.hide"),
  };
  const credentialsHint = credentialsStored && saved?.credentialRevision
    ? translate("settings.storage.credentials.hint.stored", {
      revision: saved.credentialRevision,
    })
    : translate("settings.storage.credentials.hint.new");
  const pairError = half
    ? translate("settings.storage.credentials.pair")
    : undefined;
  const accountError = accountInvalid
    ? translate("settings.storage.accountId.invalid")
    : undefined;
  const bucketError = bucketInvalid
    ? translate("settings.storage.bucket.invalid")
    : undefined;
  const accessError = pairError && values.accessKeyId === ""
    ? pairError
    : accessTooLong
    ? translate("settings.storage.credentials.tooLong")
    : undefined;
  const secretError = pairError && values.secretAccessKey === ""
    ? pairError
    : secretTooLong
    ? translate("settings.storage.credentials.tooLong")
    : undefined;
  const accountHint = translate("settings.storage.accountId.hint");
  const bucketHint = translate("settings.storage.bucket.hint");
  return (
    <section
      aria-labelledby={`${ids.accountId}-heading`}
      data-testid="skill-storage"
    >
      <div className="flex flex-col gap-4">
        <SkillPanel
          title={
            <span id={`${ids.accountId}-heading`}>
              {translate("settings.storage.heading")}
            </span>
          }
        >
          <p className="text-sm text-foreground/70">
            {translate("settings.storage.description")}
          </p>
          {view === "loading"
            ? (
              <LoadingArea>
                <div aria-busy="true" className="flex flex-col gap-2">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              </LoadingArea>
            )
            : null}
          {view === "forbidden"
            ? (
              <ArtifactNotice tone="information">
                {translate("settings.storage.forbidden")}
              </ArtifactNotice>
            )
            : null}
          {view === "error"
            ? (
              <ArtifactNotice
                action={
                  <Button onClick={onReload} type="button">
                    {translate("settings.storage.retry")}
                  </Button>
                }
                tone="error"
              >
                {translate("settings.storage.loadError")}
              </ArtifactNotice>
            )
            : null}
          {view === "ready" && saved
            ? (
              <>
                <DetailList>
                  <DetailItem
                    description={translate(
                      saved.backend === "r2"
                        ? "settings.storage.backend.r2"
                        : "settings.storage.backend.filesystem",
                    )}
                    title={translate("settings.storage.backend")}
                  />
                  {saved.accountId
                    ? (
                      <DetailItem
                        description={saved.accountId}
                        title={translate("settings.storage.account")}
                      />
                    )
                    : null}
                  {saved.bucket
                    ? (
                      <DetailItem
                        description={saved.bucket}
                        title={translate("settings.storage.bucket")}
                      />
                    )
                    : null}
                  <DetailItem
                    description={credentialsStored && saved.credentialRevision
                      ? translate("settings.storage.credentials.stored", {
                        revision: saved.credentialRevision,
                        date: date(saved.credentialUpdatedAt),
                      })
                      : translate("settings.storage.credentials.none")}
                    title={translate("settings.storage.credentials")}
                  />
                </DetailList>
                <p className="text-sm text-foreground/70">
                  {translate("settings.storage.backend.note")}
                </p>
                {!credentialsStored
                  ? (
                    <NothingHereState
                      description={translate(
                        "settings.storage.unconfigured.description",
                      )}
                      size="panel"
                      title={translate("settings.storage.unconfigured.title")}
                    />
                  )
                  : null}
                {locked
                  ? (
                    <p className="text-sm text-foreground/70">
                      {translate("settings.storage.locked")}
                    </p>
                  )
                  : null}
              </>
            )
            : null}
        </SkillPanel>
        {view === "ready" && saved
          ? (
            <>
              <SkillPanel
                title={translate(
                  credentialsStored
                    ? "settings.storage.form.update"
                    : "settings.storage.form.configure",
                )}
              >
                <form
                  aria-busy={saving || undefined}
                  data-testid="skill-storage-form"
                  noValidate
                  onSubmit={submit}
                >
                  <div className="flex flex-col gap-4">
                    <FormField
                      error={accountError}
                      hint={accountHint}
                      htmlFor={ids.accountId}
                      label={translate("settings.storage.accountId.label")}
                      required
                    >
                      <Input
                        aria-describedby={fieldDescription(
                          ids.accountId,
                          accountError,
                          accountHint,
                        )}
                        aria-invalid={accountInvalid || undefined}
                        autoComplete="off"
                        disabled={saving}
                        id={ids.accountId}
                        name="accountId"
                        onChange={(event) =>
                          onChange("accountId", event.target.value)}
                        readOnly={locked}
                        required
                        type="text"
                        value={values.accountId}
                      />
                    </FormField>
                    <FormField
                      error={bucketError}
                      hint={bucketHint}
                      htmlFor={ids.bucket}
                      label={translate("settings.storage.bucket.label")}
                      required
                    >
                      <Input
                        aria-describedby={fieldDescription(
                          ids.bucket,
                          bucketError,
                          bucketHint,
                        )}
                        aria-invalid={bucketInvalid || undefined}
                        autoComplete="off"
                        disabled={saving}
                        id={ids.bucket}
                        name="bucket"
                        onChange={(event) =>
                          onChange("bucket", event.target.value)}
                        readOnly={locked}
                        required
                        type="text"
                        value={values.bucket}
                      />
                    </FormField>
                    <FormField
                      error={accessError}
                      hint={credentialsHint}
                      htmlFor={ids.accessKeyId}
                      label={translate("settings.storage.accessKeyId.label")}
                      required={!credentialsStored}
                    >
                      <SecretInput
                        autoComplete="new-password"
                        aria-describedby={fieldDescription(
                          ids.accessKeyId,
                          accessError,
                          credentialsHint,
                        )}
                        disabled={saving}
                        id={ids.accessKeyId}
                        aria-invalid={(accessTooLong ||
                          (half && values.accessKeyId === "")) || undefined}
                        name="accessKeyId"
                        onChange={(event) =>
                          onChange("accessKeyId", event.currentTarget.value)}
                        required={!credentialsStored}
                        revealLabels={reveal}
                        value={values.accessKeyId}
                      />
                    </FormField>
                    <FormField
                      error={secretError}
                      htmlFor={ids.secretAccessKey}
                      label={translate(
                        "settings.storage.secretAccessKey.label",
                      )}
                      required={!credentialsStored}
                    >
                      <SecretInput
                        autoComplete="new-password"
                        aria-describedby={fieldDescription(
                          ids.secretAccessKey,
                          secretError,
                          undefined,
                        )}
                        disabled={saving}
                        id={ids.secretAccessKey}
                        aria-invalid={(secretTooLong ||
                          (half && values.secretAccessKey === "")) || undefined}
                        name="secretAccessKey"
                        onChange={(event) =>
                          onChange(
                            "secretAccessKey",
                            event.currentTarget.value,
                          )}
                        required={!credentialsStored}
                        revealLabels={reveal}
                        value={values.secretAccessKey}
                      />
                    </FormField>
                    {outcome
                      ? (
                        <ArtifactNotice tone={outcome.tone}>
                          {translate(outcome.body)}
                          {outcome.tone === "error"
                            ? ` ${translate("settings.storage.cleared")}`
                            : ""}
                        </ArtifactNotice>
                      )
                      : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        aria-busy={saving || undefined}
                        disabled={!ready || saving}
                        type="submit"
                      >
                        {saving
                          ? (
                            <Loader2Icon
                              aria-hidden="true"
                              className="animate-spin"
                            />
                          )
                          : null}
                        {translate(
                          saving
                            ? "settings.storage.saving"
                            : "settings.storage.submit",
                        )}
                      </Button>
                    </div>
                  </div>
                </form>
              </SkillPanel>
              {credentialsStored
                ? (
                  <SkillPanel
                    title={translate("settings.storage.verify.heading")}
                  >
                    <p className="text-sm text-foreground/70">
                      {translate("settings.storage.verify.description")}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        aria-busy={verifying || undefined}
                        disabled={verifying || saving}
                        onClick={onVerify}
                        type="button"
                        variant="outline"
                      >
                        {verifying
                          ? (
                            <Loader2Icon
                              aria-hidden="true"
                              className="animate-spin"
                            />
                          )
                          : null}
                        {translate(
                          verifying
                            ? "settings.storage.verify.running"
                            : "settings.storage.verify.action",
                        )}
                      </Button>
                    </div>
                    {verification.state === "done"
                      ? (
                        <ArtifactNotice
                          tone={verification.outcome === "verified"
                            ? "success"
                            : "error"}
                        >
                          {translate(OUTCOME_COPY[verification.outcome])}
                        </ArtifactNotice>
                      )
                      : null}
                    {verification.state === "failed"
                      ? (
                        <ArtifactNotice tone="error">
                          {translate("settings.storage.verify.failed")}
                        </ArtifactNotice>
                      )
                      : null}
                  </SkillPanel>
                )
                : null}
            </>
          )
          : null}
      </div>
    </section>
  );
}
