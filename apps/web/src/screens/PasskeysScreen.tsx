import { Link } from "@tanstack/react-router";
import { KeyRoundIcon } from "lucide-react";
import { Notice, PageFrame, PageTitle, Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  DescriptionItem,
  DescriptionList,
} from "@/components/ui/description-list";
import { Input } from "@/components/ui/input";
import { useEffect, useRef } from "react";
import { SECURITY_SETTINGS_PATH } from "../app/auth-paths.ts";
import type { SecurityFailure } from "../app/security-failures.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  isDisconnected,
  SecurityAsyncBoundary,
  type SecurityAsyncKind,
} from "./security-async.tsx";
import { ActionLink } from "./action-link.tsx";
import { PasswordNotSetNotice } from "./password-not-set.tsx";
import { fieldDescription, FormField } from "@/components/form-field";
import { BusyButton } from "./settings-kit/busy-button.tsx";
import { ButtonRow } from "./settings-kit/button-row.tsx";
import { SecretInput } from "./settings-kit/secret-input.tsx";
import { SettingsEmpty } from "./settings-kit/settings-empty.tsx";
import { SettingsRowList, SettingsRow } from "./settings-kit/settings-row.tsx";
import { OneTimeCodeInput } from "./settings-kit/two-factor.tsx";

export const PASSKEY_RENAME_INPUT_ID = "passkey-rename-name";
export const PASSKEY_REMOVE_PASSWORD_INPUT_ID = "passkey-remove-password";
export const PASSKEY_REMOVE_CODE_INPUT_ID = "passkey-remove-code";

export type PasskeyRow = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
};

export type PasskeysView =
  | { readonly kind: "list" }
  | { readonly kind: "rename"; readonly passkeyId: string }
  | { readonly kind: "remove"; readonly passkeyId: string };

export type PasskeysScreenProps = {
  readonly view: PasskeysView;
  readonly passkeys: readonly PasskeyRow[];
  readonly notice: string | null;
  readonly nameDraft: string;
  readonly passwordDraft: string;
  readonly factorRequired: boolean;
  readonly codeKind: "totp" | "backup";
  readonly passwordless: boolean;
  readonly onToggleCodeKind: () => void;
  readonly codeDraft: string;
  readonly pending: boolean;
  readonly failure: SecurityFailure | "failed" | null;
  readonly async: SecurityAsyncKind | null;
  readonly addTo: string;
  readonly onRename: (passkeyId: string) => void;
  readonly onRemove: (passkeyId: string) => void;
  readonly onNameChange: (value: string) => void;
  readonly onPasswordChange: (value: string) => void;
  readonly onCodeChange: (value: string) => void;
  readonly onSignOutThenSignIn: () => void;
  readonly onSubmitRename: () => void;
  readonly onSubmitRemove: () => void;
  readonly onCancel: () => void;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly onRefresh: () => void;
};

export function PasskeysScreen(props: PasskeysScreenProps) {
  const { translate } = useI18n();
  const { async, failure, view } = props;
  const target = view.kind === "list"
    ? null
    : props.passkeys.find((passkey) => passkey.id === view.passkeyId) ?? null;
  const openerRef = useRef<string | null>(null);
  const previousView = useRef<PasskeysView["kind"]>(view.kind);
  useEffect(() => {
    const before = previousView.current;
    previousView.current = view.kind;
    if (before === view.kind) return;
    if (view.kind === "rename") {
      document.getElementById(PASSKEY_RENAME_INPUT_ID)?.focus();
    } else if (view.kind === "remove") {
      (document.getElementById(PASSKEY_REMOVE_PASSWORD_INPUT_ID) ??
        document.querySelector<HTMLElement>("[data-passkey-back]"))?.focus();
    } else {
      (document.querySelector<HTMLElement>(
        `[data-passkey-opener="${CSS.escape(openerRef.current ?? "")}"]`,
      ) ?? document.querySelector<HTMLElement>("[data-passkey-opener]") ??
        document.querySelector<HTMLElement>("[data-passkey-add]"))?.focus();
    }
  }, [view]);

  const base = {
    framed: true,
    kind: async,
    emptyDescription: translate("passkeys.emptyDescription"),
    emptyTitle: translate("passkeys.emptyTitle"),
    onRefresh: props.onRefresh,
    onReload: props.onReload,
    onRetry: props.onRetry,
  };

  if (view.kind === "rename") {
    const name = target?.name ?? "";
    return (
      <PageFrame
        data-testid="passkeys-rename"
        className="[overflow-wrap:anywhere]"
      >
        <PageTitle
          title={translate("passkeys.rename.title")}
          subtitle={translate("passkeys.rename.description")}
        />
        <SecurityAsyncBoundary {...base}>
          <Panel>
            <div className="flex flex-col gap-4">
              {failure === null ? null : (
                <Notice tone="error">
                  {translate("passkeys.rename.failed")}
                </Notice>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  props.onSubmitRename();
                }}
              >
                <div className="flex flex-col gap-4">
                  <FormField
                    htmlFor={PASSKEY_RENAME_INPUT_ID}
                    label={translate("passkeys.rename.nameLabel")}
                  >
                    <Input
                      aria-describedby={fieldDescription(
                        PASSKEY_RENAME_INPUT_ID,
                        undefined,
                        undefined,
                      )}
                      className="min-h-(--target-min)"
                      autoComplete="off"
                      id={PASSKEY_RENAME_INPUT_ID}
                      name="passkey-name"
                      onChange={(event) =>
                        props.onNameChange(event.target.value)}
                      type="text"
                      value={props.nameDraft}
                    />
                  </FormField>
                  <ButtonRow>
                    <BusyButton
                      aria-label={translate("passkeys.rename.saveAria", {
                        name,
                      })}
                      disabled={isDisconnected(async)}
                      busy={props.pending}
                      type="submit"
                    >
                      {translate(
                        props.pending
                          ? "auth.common.pendingAction"
                          : "passkeys.rename.save",
                      )}
                    </BusyButton>
                    <Button
                      className="pointer-coarse:h-11"
                      onClick={props.onCancel}
                      type="button"
                      variant="ghost"
                    >
                      {translate("passkeys.rename.cancel")}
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

  if (view.kind === "remove") {
    const name = target?.name ?? "";
    const failureKind = failure === null || failure === "failed"
      ? null
      : failure.kind;
    const blocked = failureKind === "lastSignInMethod";
    const signInRequired = failureKind === "passwordNotSet";
    const codeInvalid = failureKind === "invalidCode";
    return (
      <PageFrame
        data-testid="passkeys-remove"
        className="[overflow-wrap:anywhere]"
      >
        <PageTitle
          title={translate("passkeys.remove.title")}
          subtitle={translate("passkeys.remove.description", { name })}
        />
        <SecurityAsyncBoundary {...base}>
          <Panel>
            <div className="flex flex-col gap-4">
              <DescriptionList>
                <DescriptionItem
                  description={target?.description}
                  icon={<KeyRoundIcon aria-hidden="true" className="size-5" />}
                  title={name}
                />
              </DescriptionList>
              {signInRequired ? null : (
                <Notice
                  tone={blocked || failure === null || props.factorRequired &&
                      failureKind === "factorRequired"
                    ? "warning"
                    : "error"}
                >
                  {blocked
                    ? translate("passkeys.remove.blocked")
                    : failure === null
                    ? translate("passkeys.remove.warning")
                    : failureKind === "factorRequired"
                    ? translate(
                      props.codeKind === "backup"
                        ? "passkeys.remove.factorNoticeBackup"
                        : "passkeys.remove.factorNotice",
                    )
                    : failureKind === "invalidCode"
                    ? translate("passkeys.remove.codeError")
                    : failureKind === "invalidPassword"
                    ? translate("passkeys.remove.passwordError")
                    : translate("passkeys.remove.failed")}
                </Notice>
              )}
              {signInRequired
                ? (
                  <PasswordNotSetNotice
                    onSignOutThenSignIn={props.onSignOutThenSignIn}
                  />
                )
                : null}
              {blocked
                ? (
                  <div>
                    <Button
                      className="pointer-coarse:h-11"
                      asChild
                      variant="outline"
                    >
                      <Link data-passkey-back="" to={SECURITY_SETTINGS_PATH}>
                        {translate("passkeys.remove.backToMethods")}
                      </Link>
                    </Button>
                  </div>
                )
                : signInRequired
                ? null
                : (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      props.onSubmitRemove();
                    }}
                  >
                    <div className="flex flex-col gap-4">
                      {props.passwordless
                        ? (
                          <Notice tone="information">
                            {translate("settings.passwordless.note")}
                          </Notice>
                        )
                        : (
                          <FormField
                            error={failure !== null && failure !== "failed" &&
                                failure.kind === "invalidPassword"
                              ? translate("passkeys.remove.passwordError")
                              : undefined}
                            htmlFor={PASSKEY_REMOVE_PASSWORD_INPUT_ID}
                            label={translate("passkeys.remove.passwordLabel")}
                          >
                            <SecretInput
                              aria-describedby={fieldDescription(
                                PASSKEY_REMOVE_PASSWORD_INPUT_ID,
                                failure !== null && failure !== "failed" &&
                                  failure.kind === "invalidPassword"
                                  ? translate("passkeys.remove.passwordError")
                                  : undefined,
                                undefined,
                              )}
                              autoComplete="current-password"
                              id={PASSKEY_REMOVE_PASSWORD_INPUT_ID}
                              invalid={failure !== null &&
                                failure !== "failed" &&
                                failure.kind === "invalidPassword"}
                              name="current-password"
                              onValueChange={props.onPasswordChange}
                              placeholder={translate(
                                "passkeys.remove.passwordPlaceholder",
                              )}
                              revealLabels={{
                                hide: translate("auth.signIn.hidePassword"),
                                show: translate("auth.signIn.showPassword"),
                              }}
                              value={props.passwordDraft}
                            />
                          </FormField>
                        )}
                      {props.factorRequired
                        ? (
                          <FormField
                            error={codeInvalid
                              ? translate("passkeys.remove.codeError")
                              : undefined}
                            hint={translate(
                              props.codeKind === "backup"
                                ? "auth.twoFactor.backup.hint"
                                : "auth.twoFactor.codeHint",
                            )}
                            htmlFor={PASSKEY_REMOVE_CODE_INPUT_ID}
                            label={translate(
                              props.codeKind === "backup"
                                ? "auth.twoFactor.backupCode"
                                : "auth.twoFactor.code",
                            )}
                          >
                            <OneTimeCodeInput
                              describedBy={fieldDescription(
                                PASSKEY_REMOVE_CODE_INPUT_ID,
                                codeInvalid
                                  ? translate("passkeys.remove.codeError")
                                  : undefined,
                                translate(
                                  props.codeKind === "backup"
                                    ? "auth.twoFactor.backup.hint"
                                    : "auth.twoFactor.codeHint",
                                ),
                              )}
                              id={PASSKEY_REMOVE_CODE_INPUT_ID}
                              invalid={codeInvalid}
                              kind={props.codeKind}
                              name="code"
                              onChange={props.onCodeChange}
                              placeholder={translate(
                                props.codeKind === "backup"
                                  ? "auth.twoFactor.backup.placeholder"
                                  : "auth.twoFactor.challenge.codePlaceholder",
                              )}
                              value={props.codeDraft}
                            />
                          </FormField>
                        )
                        : null}
                      {props.factorRequired
                        ? (
                          <ActionLink
                            href="?"
                            onActivate={props.onToggleCodeKind}
                          >
                            {translate(
                              props.codeKind === "backup"
                                ? "auth.twoFactor.useAuthenticator"
                                : "auth.twoFactor.useBackupCode",
                            )}
                          </ActionLink>
                        )
                        : null}
                      <ButtonRow>
                        <BusyButton
                          aria-label={translate("passkeys.remove.confirmAria", {
                            name,
                          })}
                          disabled={isDisconnected(async)}
                          busy={props.pending}
                          type="submit"
                          variant="destructive"
                        >
                          {translate(
                            props.pending
                              ? "auth.common.pendingAction"
                              : "passkeys.remove.confirm",
                          )}
                        </BusyButton>
                        <Button
                          className="pointer-coarse:h-11"
                          onClick={props.onCancel}
                          type="button"
                          variant="ghost"
                        >
                          {translate("passkeys.remove.cancel")}
                        </Button>
                      </ButtonRow>
                    </div>
                  </form>
                )}
              {blocked || signInRequired
                ? (
                  <ButtonRow>
                    <Button
                      className="pointer-coarse:h-11"
                      onClick={props.onCancel}
                      type="button"
                      variant="ghost"
                    >
                      {translate("passkeys.remove.cancel")}
                    </Button>
                  </ButtonRow>
                )
                : null}
            </div>
          </Panel>
        </SecurityAsyncBoundary>
      </PageFrame>
    );
  }

  return (
    <PageFrame data-testid="passkeys-list">
      <PageTitle
        title={translate("passkeys.title")}
        subtitle={translate("passkeys.description")}
        actions={props.passkeys.length === 0
          ? undefined
          : (
            <Button className="pointer-coarse:h-11" asChild>
              <Link data-passkey-add="" to={props.addTo}>
                {translate("passkeys.addAction")}
              </Link>
            </Button>
          )}
      />
      <SecurityAsyncBoundary
        {...base}
        emptyAction={
          <Button className="pointer-coarse:h-11" asChild>
            <Link to={props.addTo}>
              {translate("passkeys.addAction")}
            </Link>
          </Button>
        }
      >
        {props.notice === null
          ? null
          : <Notice tone="success">{props.notice}</Notice>}
        {props.passkeys.length === 0
          ? (
            <Panel>
              <SettingsEmpty
                action={
                  <Button className="pointer-coarse:h-11" asChild>
                    <Link data-passkey-add="" to={props.addTo}>
                      {translate("passkeys.addAction")}
                    </Link>
                  </Button>
                }
                data-testid="passkeys-none"
                description={translate("passkeys.emptyDescription")}
                title={translate("passkeys.emptyTitle")}
              />
            </Panel>
          )
          : (
            <Panel>
              <SettingsRowList
                data-testid="passkeys-rows"
                label={translate("passkeys.listLabel")}
              >
                {props.passkeys.map((passkey) => (
                  <SettingsRow
                    key={passkey.id}
                    actions={
                      <ButtonRow>
                        <Button
                          className="pointer-coarse:h-11"
                          aria-label={translate("passkeys.renameAria", {
                            name: passkey.name,
                          })}
                          data-passkey-opener={`rename:${passkey.id}`}
                          onClick={() => {
                            openerRef.current = `rename:${passkey.id}`;
                            props.onRename(passkey.id);
                          }}
                          variant="ghost"
                        >
                          {translate("passkeys.renameLink")}
                        </Button>
                        <Button
                          className="pointer-coarse:h-11"
                          variant="destructive"
                          aria-label={translate("passkeys.removeAria", {
                            name: passkey.name,
                          })}
                          data-passkey-opener={`remove:${passkey.id}`}
                          onClick={() => {
                            openerRef.current = `remove:${passkey.id}`;
                            props.onRemove(passkey.id);
                          }}
                        >
                          {translate("passkeys.removeLink")}
                        </Button>
                      </ButtonRow>
                    }
                    description={passkey.description}
                    icon={<KeyRoundIcon />}
                    title={passkey.name}
                  />
                ))}
              </SettingsRowList>
            </Panel>
          )}
        <p className="text-xs text-muted-foreground">
          {translate("passkeys.privacyHint")}
        </p>
      </SecurityAsyncBoundary>
    </PageFrame>
  );
}
