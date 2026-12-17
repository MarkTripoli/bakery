import { type FormEvent, useId } from "react";
import { fieldDescription, FormField } from "@/components/form-field";
import { Notice } from "@/components/page-layout";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";

export type ExistingAppValues = {
  readonly appId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly privateKey: string;
  readonly webhookSecret: string;
};

export const EMPTY_EXISTING_APP: ExistingAppValues = {
  appId: "",
  clientId: "",
  clientSecret: "",
  privateKey: "",
  webhookSecret: "",
};

export type ExistingAppStatus =
  | "idle"
  | "saving"
  | "saved"
  | "rejected"
  | "malformed"
  | "stale"
  | "appMismatch"
  | "githubUnavailable"
  | "unavailable"
  | "failed";

export type StoredSecretRevisions = {
  readonly clientSecret: number | null;
  readonly privateKey: number | null;
  readonly webhookSecret: number | null;
};

export type ExistingGitHubAppFormProps = {
  readonly mode: "register" | "replace";
  readonly values: ExistingAppValues;
  readonly status: ExistingAppStatus;

  readonly stored: StoredSecretRevisions | null;
  readonly onChange: (field: keyof ExistingAppValues, value: string) => void;
  readonly onSubmit: () => void;
  readonly heading?: boolean;
};

const STATUS_COPY: Readonly<
  Record<
    Exclude<ExistingAppStatus, "idle" | "saving">,
    { readonly tone: "success" | "error"; readonly body: MessageKey }
  >
> = {
  saved: { tone: "success", body: "settings.integrations.existing.saved" },
  rejected: { tone: "error", body: "settings.integrations.existing.rejected" },
  malformed: {
    tone: "error",
    body: "settings.integrations.existing.malformed",
  },
  stale: { tone: "error", body: "settings.integrations.existing.stale" },
  appMismatch: {
    tone: "error",
    body: "settings.integrations.existing.appMismatch",
  },
  githubUnavailable: {
    tone: "error",
    body: "settings.integrations.existing.githubUnavailable",
  },
  unavailable: {
    tone: "error",
    body: "settings.integrations.existing.unavailable",
  },
  failed: { tone: "error", body: "settings.integrations.existing.failed" },
};

const MAX_LENGTH: Readonly<
  Record<Exclude<keyof ExistingAppValues, "appId">, number>
> = {
  clientId: 100,
  clientSecret: 4096,
  privateKey: 16384,
  webhookSecret: 4096,
};

export function parseAppId(value: string): number | null {
  if (!/^[1-9][0-9]{0,15}$/.test(value.trim())) return null;
  const id = Number(value.trim());
  return Number.isSafeInteger(id) ? id : null;
}

export function ExistingGitHubAppForm(
  { mode, values, status, stored, onChange, onSubmit, heading = true }:
    ExistingGitHubAppFormProps,
) {
  const { translate } = useI18n();
  const ids = {
    appId: useId(),
    clientId: useId(),
    clientSecret: useId(),
    privateKey: useId(),
    webhookSecret: useId(),
  };
  const saving = status === "saving";
  const appIdInvalid = values.appId.trim() !== "" &&
    parseAppId(values.appId) === null;
  const tooLong = (field: keyof typeof MAX_LENGTH) =>
    values[field].length > MAX_LENGTH[field];
  const tooLongError = (field: keyof typeof MAX_LENGTH) =>
    tooLong(field)
      ? translate("settings.integrations.existing.tooLong")
      : undefined;
  const ready = parseAppId(values.appId) !== null &&
    !(Object.keys(MAX_LENGTH) as (keyof typeof MAX_LENGTH)[]).some(tooLong) &&
    values.clientId.trim() !== "" && values.privateKey.trim() !== "" &&
    (mode === "replace" || values.clientSecret !== "");
  const storedHint = (revision: number | null | undefined) =>
    revision === null || revision === undefined
      ? translate("settings.integrations.existing.notStored")
      : translate("settings.integrations.existing.stored", { revision });
  const reveal = {
    show: translate("settings.integrations.existing.show"),
    hide: translate("settings.integrations.existing.hide"),
  };
  const outcome = status === "idle" || status === "saving" ||
      status === "saved"
    ? null
    : STATUS_COPY[status];
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (ready && !saving) onSubmit();
  };
  const appIdError = appIdInvalid
    ? translate("settings.integrations.existing.appId.invalid")
    : undefined;
  const appIdHint = translate("settings.integrations.existing.appId.hint");
  const clientSecretHint = mode === "replace"
    ? storedHint(stored?.clientSecret)
    : undefined;
  const privateKeyHint = mode === "replace" && stored?.privateKey
    ? translate("settings.integrations.existing.storedKey", {
      revision: stored.privateKey,
    })
    : translate("settings.integrations.existing.privateKey.hint");
  const webhookHint = mode === "replace"
    ? storedHint(stored?.webhookSecret)
    : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {heading
        ? (
          <h2 className="m-0 text-base font-medium text-foreground">
            {translate(
              mode === "register"
                ? "settings.integrations.existing.heading"
                : "settings.integrations.replace.heading",
            )}
          </h2>
        )
        : null}
      <p className="m-0 text-sm text-muted-foreground">
        {translate(
          mode === "register"
            ? "settings.integrations.existing.description"
            : "settings.integrations.replace.description",
        )}
      </p>
      {outcome
        ? (
          <Notice tone={outcome.tone}>
            {translate(outcome.body)}
            {outcome.tone === "error"
              ? ` ${translate("settings.integrations.existing.cleared")}`
              : ""}
          </Notice>
        )
        : null}
      <form
        aria-busy={saving || undefined}
        className="flex min-w-0 flex-col gap-4"
        data-testid={`github-existing-app-${mode}`}
        noValidate
        onSubmit={submit}
      >
        <FormField
          error={appIdError}
          hint={appIdHint}
          htmlFor={ids.appId}
          label={translate("settings.integrations.existing.appId")}
          required
        >
          <Input
            aria-describedby={fieldDescription(
              ids.appId,
              appIdError,
              appIdHint,
            )}
            aria-invalid={appIdInvalid || undefined}
            autoComplete="off"
            disabled={saving}
            id={ids.appId}
            inputMode="numeric"
            name="appId"
            onChange={(event) => onChange("appId", event.target.value)}
            readOnly={mode === "replace"}
            required
            type="text"
            value={values.appId}
          />
        </FormField>
        <FormField
          error={tooLongError("clientId")}
          htmlFor={ids.clientId}
          label={translate("settings.integrations.existing.clientId")}
          required
        >
          <Input
            aria-describedby={fieldDescription(
              ids.clientId,
              tooLongError("clientId"),
              undefined,
            )}
            aria-invalid={tooLong("clientId") || undefined}
            autoComplete="off"
            disabled={saving}
            id={ids.clientId}
            name="clientId"
            onChange={(event) => onChange("clientId", event.target.value)}
            required
            type="text"
            value={values.clientId}
          />
        </FormField>
        <FormField
          error={tooLongError("clientSecret")}
          hint={clientSecretHint}
          htmlFor={ids.clientSecret}
          label={translate("settings.integrations.existing.clientSecret")}
          required={mode === "register"}
        >
          <SecretInput
            aria-describedby={fieldDescription(
              ids.clientSecret,
              tooLongError("clientSecret"),
              clientSecretHint,
            )}
            autoComplete="new-password"
            disabled={saving}
            id={ids.clientSecret}
            invalid={tooLong("clientSecret")}
            name="clientSecret"
            onValueChange={(value) => onChange("clientSecret", value)}
            required={mode === "register"}
            revealLabels={reveal}
            value={values.clientSecret}
          />
        </FormField>
        <FormField
          error={tooLongError("privateKey")}
          hint={privateKeyHint}
          htmlFor={ids.privateKey}
          label={translate("settings.integrations.existing.privateKey")}
          required
        >
          <Textarea
            aria-describedby={fieldDescription(
              ids.privateKey,
              tooLongError("privateKey"),
              privateKeyHint,
            )}
            aria-invalid={tooLong("privateKey") || undefined}
            autoComplete="off"
            className="font-mono text-xs"
            disabled={saving}
            id={ids.privateKey}
            name="privateKey"
            onChange={(event) => onChange("privateKey", event.target.value)}
            required
            rows={6}
            spellCheck={false}
            value={values.privateKey}
          />
        </FormField>
        <FormField
          error={tooLongError("webhookSecret")}
          hint={webhookHint}
          htmlFor={ids.webhookSecret}
          label={translate("settings.integrations.existing.webhookSecret")}
        >
          <SecretInput
            aria-describedby={fieldDescription(
              ids.webhookSecret,
              tooLongError("webhookSecret"),
              webhookHint,
            )}
            autoComplete="new-password"
            disabled={saving}
            id={ids.webhookSecret}
            invalid={tooLong("webhookSecret")}
            name="webhookSecret"
            onValueChange={(value) => onChange("webhookSecret", value)}
            revealLabels={reveal}
            value={values.webhookSecret}
          />
        </FormField>
        <div className="flex flex-wrap gap-2">
          <BusyButton busy={saving} disabled={!ready} type="submit">
            {translate(
              saving
                ? "settings.integrations.existing.saving"
                : mode === "register"
                ? "settings.integrations.existing.submit"
                : "settings.integrations.replace.submit",
            )}
          </BusyButton>
        </div>
      </form>
    </div>
  );
}
