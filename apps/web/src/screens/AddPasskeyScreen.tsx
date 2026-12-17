import { Link } from "@tanstack/react-router";
import { KeyRoundIcon } from "lucide-react";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { Input } from "@/components/ui/input";
import { InlineRouterLink } from "@/app/router-link";
import { PASSKEYS_SETTINGS_PATH } from "../app/auth-paths.ts";
import type { SecurityFailure } from "../app/security-failures.ts";
import { formatWait } from "../app/retry-wait.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { PasswordNotSetNotice } from "./password-not-set.tsx";
import { fieldDescription, FormField } from "@/components/form-field";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";

export const PASSKEY_ADD_NAME_INPUT_ID = "passkey-add-name";
export const PASSKEY_ADD_PASSWORD_INPUT_ID = "passkey-add-password";

export type AddPasskeyStep =
  | "form"
  | "prompt"
  | "canceled"
  | "unsupported"
  | "failed"
  | "success";

export type AddPasskeyScreenProps = {
  readonly step: AddPasskeyStep;
  readonly nameDraft: string;
  readonly passwordDraft: string;
  readonly passwordless: boolean;
  readonly email: string;
  readonly savedName: string;
  readonly pending: boolean;
  readonly failure: SecurityFailure | null;
  readonly async: SecurityAsyncKind | null;
  readonly onNameChange: (value: string) => void;
  readonly onPasswordChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly manageTo: string;
  readonly onTryAgain: () => void;
  readonly onSignOutThenSignIn: () => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function AddPasskeyScreen(props: AddPasskeyScreenProps) {
  const { locale, translate } = useI18n();
  const { async, step } = props;

  if (step === "success") {
    return (
      <PageFrame data-testid="passkey-add-success">
        <PageTitle
          title={translate("passkeys.add.successTitle")}
          subtitle={translate("passkeys.add.successDescription", {
            name: props.savedName,
          })}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <Notice tone="success">
              {translate("passkeys.add.successNotice")}
            </Notice>
            <div>
              <Button className="pointer-coarse:h-11" asChild>
                <Link to={props.manageTo}>
                  {translate("passkeys.add.manage")}
                </Link>
              </Button>
            </div>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  if (step === "unsupported") {
    return (
      <PageFrame data-testid="passkey-add-unsupported">
        <PageTitle
          title={translate("passkeys.add.unsupportedTitle")}
          subtitle={translate("passkeys.add.unsupportedDescription")}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <Notice tone="information">
              {translate("passkeys.add.unsupportedNotice")}
            </Notice>
            <div>
              <Button className="pointer-coarse:h-11" asChild variant="outline">
                <Link to={PASSKEYS_SETTINGS_PATH}>
                  {translate("passkeys.add.backToPasskeys")}
                </Link>
              </Button>
            </div>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  if (step === "canceled" || step === "failed") {
    return (
      <PageFrame data-testid={`passkey-add-${step}`}>
        <PageTitle
          title={translate(
            step === "canceled"
              ? "passkeys.add.canceledTitle"
              : "passkeys.add.failedTitle",
          )}
          subtitle={translate(
            step === "canceled"
              ? "passkeys.add.canceledDescription"
              : "passkeys.add.failedNotice",
          )}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <Button className="pointer-coarse:h-11" onClick={props.onTryAgain}>
              {translate("passkeys.add.tryAgain")}
            </Button>
            <p className="text-sm">
              <InlineRouterLink to={PASSKEYS_SETTINGS_PATH}>
                {translate("passkeys.add.backToPasskeys")}
              </InlineRouterLink>
            </p>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  if (step === "prompt") {
    return (
      <PageFrame data-testid="passkey-add-prompt">
        <PageTitle
          title={translate("passkeys.add.promptTitle")}
          subtitle={translate("passkeys.add.promptDescription")}
        />
        <Panel>
          <div className="flex flex-col gap-4">
            <DescriptionList>
              <DescriptionItem
                description={translate("passkeys.add.promptIdentity", {
                  email: props.email,
                })}
                icon={<KeyRoundIcon aria-hidden="true" className="size-5" />}
                title={props.nameDraft}
              />
            </DescriptionList>
            <Notice tone="information">
              {translate("passkeys.add.promptNotice")}
            </Notice>
            <ButtonRow>
              <Button
                className="pointer-coarse:h-11"
                onClick={props.onCancel}
                type="button"
                variant="ghost"
              >
                {translate("passkeys.add.promptCancel")}
              </Button>
            </ButtonRow>
          </div>
        </Panel>
      </PageFrame>
    );
  }

  return (
    <PageFrame data-testid="passkey-add">
      <PageTitle
        title={translate("passkeys.add.title")}
        subtitle={translate("passkeys.add.description")}
      />
      <SecurityAsyncBoundary
        emptyDescription={translate("passkeys.add.emptyDescription")}
        emptyTitle={translate("passkeys.add.emptyTitle")}
        framed
        kind={async}
        onRefresh={props.onRefresh}
        onReload={props.onReload}
        onRetry={props.onRetry}
      >
        <Panel>
          <div className="flex flex-col gap-4">
            {props.failure === null
              ? null
              : props.failure.kind === "notice"
              ? (
                <Notice tone="error">
                  {props.failure.retryAfterSeconds === null
                    ? translate(props.failure.messageKey)
                    : translate(props.failure.messageKey, {
                      wait: formatWait(props.failure.retryAfterSeconds, locale),
                    })}
                </Notice>
              )
              : props.failure.kind === "offline"
              ? (
                <Notice tone="warning">
                  {translate("settings.async.offlineNotice")}
                </Notice>
              )
              : props.failure.kind === "passwordNotSet"
              ? (
                <PasswordNotSetNotice
                  onSignOutThenSignIn={props.onSignOutThenSignIn}
                />
              )
              : null}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                props.onSubmit();
              }}
            >
              <div className="flex flex-col gap-4">
                <FormField
                  hint={translate("passkeys.add.nameHint")}
                  htmlFor={PASSKEY_ADD_NAME_INPUT_ID}
                  label={translate("passkeys.add.nameLabel")}
                >
                  <Input
                    aria-describedby={fieldDescription(
                      PASSKEY_ADD_NAME_INPUT_ID,
                      undefined,
                      translate("passkeys.add.nameHint"),
                    )}
                    className="min-h-(--target-min)"
                    autoComplete="off"
                    id={PASSKEY_ADD_NAME_INPUT_ID}
                    name="passkey-name"
                    onChange={(event) => props.onNameChange(event.target.value)}
                    type="text"
                    value={props.nameDraft}
                  />
                </FormField>
                {props.passwordless
                  ? (
                    <Notice tone="information">
                      {translate("settings.passwordless.note")}
                    </Notice>
                  )
                  : (
                    <FormField
                      error={props.failure?.kind === "invalidPassword"
                        ? translate("passkeys.add.passwordError")
                        : undefined}
                      htmlFor={PASSKEY_ADD_PASSWORD_INPUT_ID}
                      label={translate("passkeys.add.passwordLabel")}
                    >
                      <SecretInput
                        aria-describedby={fieldDescription(
                          PASSKEY_ADD_PASSWORD_INPUT_ID,
                          props.failure?.kind === "invalidPassword"
                            ? translate("passkeys.add.passwordError")
                            : undefined,
                          undefined,
                        )}
                        autoComplete="current-password"
                        id={PASSKEY_ADD_PASSWORD_INPUT_ID}
                        invalid={props.failure?.kind === "invalidPassword"}
                        name="current-password"
                        onValueChange={props.onPasswordChange}
                        placeholder={translate(
                          "passkeys.add.passwordPlaceholder",
                        )}
                        revealLabels={{
                          hide: translate("auth.signIn.hidePassword"),
                          show: translate("auth.signIn.showPassword"),
                        }}
                        value={props.passwordDraft}
                      />
                    </FormField>
                  )}
                <ButtonRow>
                  <BusyButton
                    disabled={isDisconnected(async)}
                    busy={props.pending}
                    type="submit"
                  >
                    {translate(
                      props.pending
                        ? "auth.common.pendingAction"
                        : "passkeys.add.continue",
                    )}
                  </BusyButton>
                  <Button
                    className="pointer-coarse:h-11"
                    onClick={props.onCancel}
                    type="button"
                    variant="ghost"
                  >
                    {translate("passkeys.add.cancel")}
                  </Button>
                </ButtonRow>
              </div>
            </form>
          </div>
        </Panel>
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}
