import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { fieldDescription, FormField } from "@/components/form-field";
import {
  DataText,
  DetailItem,
  DetailList,
  Notice,
  Panel,
} from "@/components/page-layout";
import { ProviderMark } from "@/components/provider-mark";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Input } from "@/components/ui/input";
import type { MessageKey } from "@bakery/i18n";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { CopyValueButton } from "../pages/CopyValueButton.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import { SkeletonRows } from "./settings-kit/skeleton-rows.tsx";

export const CLIENT_ID_MAX = 200;
export const CLIENT_SECRET_MAX = 4096;

export type ProviderCredentialValues = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly signingSecret: string;
};

export const EMPTY_PROVIDER_CREDENTIALS: ProviderCredentialValues = {
  clientId: "",
  clientSecret: "",
  signingSecret: "",
};

export type ProviderCredentialsSaved = {
  readonly configured: boolean;
  readonly clientId: string | null;
  readonly clientSecretSavedAt: string | null;
  readonly signingSecretSavedAt: string | null;
  readonly callbackUrl: string;
};

export type ProviderCredentialsFailure = {
  readonly signingSecretSent: boolean;
  readonly signingSecretRefused: boolean;
};

export const NO_PROVIDER_CREDENTIALS_FAILURE: ProviderCredentialsFailure = {
  signingSecretSent: false,
  signingSecretRefused: false,
};

export type ProviderCredentialsView =
  | "loading"
  | "error"
  | "forbidden"
  | "ready";

export type ProviderCredentialsStatus =
  | "idle"
  | "saving"
  | "stale"
  | "failed";

export type ProviderCredentialsSectionProps = {
  readonly provider: string;
  readonly view: ProviderCredentialsView;
  readonly saved: ProviderCredentialsSaved | null;
  readonly values: ProviderCredentialValues;
  readonly status: ProviderCredentialsStatus;

  readonly guideUrl?: string;
  readonly connectAvailable?: boolean;
  readonly signingSecret?: boolean;
  readonly failure?: ProviderCredentialsFailure;
  readonly onChange: (
    field: keyof ProviderCredentialValues,
    value: string,
  ) => void;
  readonly onSubmit: () => void;
  readonly onReload: () => void;

  readonly onCancel: () => void;
};

export function providerCredentialsReady(
  values: ProviderCredentialValues,
): boolean {
  return values.clientId.trim() !== "" && values.clientSecret.trim() !== "" &&
    values.clientId.length <= CLIENT_ID_MAX &&
    values.clientSecret.length <= CLIENT_SECRET_MAX &&
    values.signingSecret.length <= CLIENT_SECRET_MAX;
}

export function ProviderCredentialsSection(
  {
    provider,
    view,
    saved,
    values,
    status,
    guideUrl,
    connectAvailable,
    signingSecret,
    failure = NO_PROVIDER_CREDENTIALS_FAILURE,
    onChange,
    onSubmit,
    onReload,
    onCancel,
  }: ProviderCredentialsSectionProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const key = (suffix: string) =>
    `integrations.${provider}.credentials.${suffix}` as MessageKey;
  const ids = {
    clientId: useId(),
    clientSecret: useId(),
    signingSecret: useId(),
  };
  const [replacing, setReplacing] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const saving = status === "saving";
  const previousStatus = useRef(status);
  useEffect(() => {
    if (previousStatus.current === "saving" && status !== "failed") {
      setReplacing(false);
    }
    previousStatus.current = status;
  }, [status]);
  const configured = saved?.configured === true;
  const showForm = !configured || replacing;
  const idMissing = attempted && values.clientId.trim() === "";
  const secretMissing = attempted && values.clientSecret.trim() === "";
  const idTooLong = values.clientId.length > CLIENT_ID_MAX;
  const secretTooLong = values.clientSecret.length > CLIENT_SECRET_MAX;
  const signingTooLong = values.signingSecret.length > CLIENT_SECRET_MAX;
  const failed = status === "failed";
  const secretAgain = failed && !secretMissing && values.clientSecret === "";
  const signingRefused = failed && failure.signingSecretRefused &&
    values.signingSecret === "";
  const signingAgain = failed && failure.signingSecretSent &&
    !failure.signingSecretRefused && values.signingSecret === "";
  const signingError = signingTooLong
    ? translate("settings.integrations.credentials.tooLong", {
      limit: CLIENT_SECRET_MAX,
    })
    : signingRefused
    ? translate(key("signingSecretRefused"))
    : signingAgain
    ? translate("settings.integrations.credentials.signingSecretAgain")
    : undefined;
  const date = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone })
        .format(new Date(value))
      : "";
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    setAttempted(true);
    if (!providerCredentialsReady(values)) return;
    onSubmit();
    setAttempted(false);
  };
  const reveal = {
    show: translate("settings.storage.show"),
    hide: translate("settings.storage.hide"),
  };
  const providerName = translate(`integrations.${provider}.name` as MessageKey);
  const idError = idMissing
    ? translate("settings.integrations.credentials.clientIdRequired")
    : idTooLong
    ? translate("settings.integrations.credentials.tooLong", {
      limit: CLIENT_ID_MAX,
    })
    : undefined;
  const secretError = secretMissing
    ? translate("settings.integrations.credentials.clientSecretRequired")
    : secretTooLong
    ? translate("settings.integrations.credentials.tooLong", {
      limit: CLIENT_SECRET_MAX,
    })
    : secretAgain
    ? translate("settings.integrations.credentials.clientSecretAgain")
    : undefined;
  const signingHint = translate(key("signingSecretHint"));
  return (
    <Panel
      aria-labelledby={`${ids.clientId}-heading`}
      data-testid={`${provider}-credentials`}
      id={provider}
      title={
        <span
          className="inline-flex items-center gap-2"
          id={`${ids.clientId}-heading`}
        >
          <ProviderMark name={providerName} provider={provider} />
          {providerName}
        </span>
      }
    >
      {connectAvailable === false
        ? (
          <p className="m-0 text-sm text-muted-foreground">
            {translate(key("soon"))}
          </p>
        )
        : null}
      {view === "loading"
        ? (
          <LoadingArea>
            <SkeletonRows rows={2} />
          </LoadingArea>
        )
        : null}
      {view === "forbidden"
        ? (
          <Notice tone="information">
            {translate("settings.integrations.forbidden")}
          </Notice>
        )
        : null}
      {view === "error"
        ? (
          <Notice
            action={
              <Button onClick={onReload} type="button" variant="outline">
                {translate("settings.integrations.retry")}
              </Button>
            }
            tone="error"
          >
            {translate(key("loadError"))}
          </Notice>
        )
        : null}
      {view === "ready" && saved
        ? (
          <>
            {configured
              ? (
                <>
                  <p className="m-0 text-sm">{translate(key("setUp"))}</p>
                  <div className="flex flex-col gap-1 text-sm">
                    <p className="m-0">
                      {translate(key("clientIdSaved"), {
                        id: saved.clientId ?? "",
                      })}
                    </p>
                    <p className="m-0">
                      {translate(key("secretSaved"), {
                        date: date(saved.clientSecretSavedAt),
                      })}
                    </p>
                    {signingSecret
                      ? (
                        <p className="m-0">
                          {saved.signingSecretSavedAt
                            ? translate(key("signingSecretSaved"), {
                              date: date(saved.signingSecretSavedAt),
                            })
                            : translate(key("signingSecretNotSaved"))}
                        </p>
                      )
                      : null}
                  </div>
                </>
              )
              : (
                <>
                  {connectAvailable === false
                    ? null
                    : (
                      <p className="m-0 text-sm text-muted-foreground">
                        {translate(key("notSet"))}
                      </p>
                    )}
                  {guideUrl
                    ? (
                      <p className="m-0 text-sm">
                        <InlineLink
                          href={guideUrl}
                          rel="noreferrer"
                          target="_blank"
                        >
                          {translate(key("guide"))} (opens in a new tab)
                        </InlineLink>
                      </p>
                    )
                    : null}
                </>
              )}
            {status === "failed"
              ? (
                <Notice tone="error">
                  {translate(
                    key(
                      failure.signingSecretSent
                        ? "saveFailedWithSigning"
                        : "saveFailed",
                    ),
                  )}
                </Notice>
              )
              : null}
            {status === "stale"
              ? <Notice tone="warning">{translate(key("stale"))}</Notice>
              : null}
            {showForm
              ? (
                <form
                  aria-busy={saving || undefined}
                  className="flex min-w-0 flex-col gap-4"
                  data-testid={`${provider}-credentials-form`}
                  noValidate
                  onSubmit={submit}
                >
                  <div className="flex min-w-0 flex-col gap-2">
                    <DetailList>
                      <DetailItem
                        action={
                          <CopyValueButton
                            label={translate(
                              "settings.integrations.credentials.copyCallback",
                            )}
                            value={saved.callbackUrl}
                          />
                        }
                        title={translate(
                          "settings.integrations.credentials.callbackLabel",
                        )}
                      >
                        <DataText data-testid={`${provider}-callback-url`}>
                          {saved.callbackUrl}
                        </DataText>
                      </DetailItem>
                    </DetailList>
                    <p className="m-0 text-sm text-muted-foreground">
                      {translate(key("callbackHint"))}
                    </p>
                  </div>
                  <FormField
                    error={idError}
                    htmlFor={ids.clientId}
                    label={translate(
                      `integrations.${provider}.fields.client_id` as MessageKey,
                    )}
                    required
                  >
                    <Input
                      aria-describedby={fieldDescription(
                        ids.clientId,
                        idError,
                        undefined,
                      )}
                      aria-invalid={idMissing || idTooLong || undefined}
                      autoComplete="off"
                      disabled={saving}
                      id={ids.clientId}
                      name="clientId"
                      onChange={(event) =>
                        onChange("clientId", event.target.value)}
                      required
                      type="text"
                      value={values.clientId}
                    />
                  </FormField>
                  <FormField
                    error={secretError}
                    htmlFor={ids.clientSecret}
                    label={translate(
                      `integrations.${provider}.fields.client_secret` as MessageKey,
                    )}
                    required
                  >
                    <SecretInput
                      aria-describedby={fieldDescription(
                        ids.clientSecret,
                        secretError,
                        undefined,
                      )}
                      autoComplete="new-password"
                      disabled={saving}
                      id={ids.clientSecret}
                      invalid={secretMissing || secretTooLong}
                      name="clientSecret"
                      onValueChange={(value) => onChange("clientSecret", value)}
                      required
                      revealLabels={reveal}
                      value={values.clientSecret}
                    />
                  </FormField>
                  {signingSecret
                    ? (
                      <FormField
                        error={signingError}
                        hint={signingHint}
                        htmlFor={ids.signingSecret}
                        label={translate(
                          `integrations.${provider}.fields.signing_secret` as MessageKey,
                        )}
                      >
                        <SecretInput
                          aria-describedby={fieldDescription(
                            ids.signingSecret,
                            signingError,
                            signingHint,
                          )}
                          autoComplete="new-password"
                          disabled={saving}
                          id={ids.signingSecret}
                          invalid={signingError !== undefined}
                          name="signingSecret"
                          onValueChange={(value) =>
                            onChange("signingSecret", value)}
                          revealLabels={reveal}
                          value={values.signingSecret}
                        />
                      </FormField>
                    )
                    : null}
                  <div className="flex flex-wrap gap-2">
                    <BusyButton busy={saving} type="submit" variant="outline">
                      {translate("settings.integrations.credentials.save")}
                    </BusyButton>
                    {configured
                      ? (
                        <Button
                          disabled={saving}
                          onClick={() => {
                            setReplacing(false);
                            setAttempted(false);
                            onCancel();
                          }}
                          type="button"
                          variant="ghost"
                        >
                          {translate(
                            "settings.integrations.credentials.cancel",
                          )}
                        </Button>
                      )
                      : null}
                  </div>
                </form>
              )
              : (
                <div>
                  <Button
                    onClick={() => setReplacing(true)}
                    type="button"
                    variant="outline"
                  >
                    {translate("settings.integrations.credentials.replace")}
                  </Button>
                </div>
              )}
          </>
        )
        : null}
    </Panel>
  );
}
