import { useEffect } from "react";
import { AppDialog } from "@/components/app-dialog";
import { FormField, fieldDescription } from "@/components/form-field";
import { LoadingButton } from "@/components/loading-button";
import { Notice as NoticeBanner } from "@/components/page-layout";
import { SelectField } from "@/components/select-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { Notice } from "../people/people-shared.ts";
import {
  isTokenScope,
  TOKEN_DAYS,
  TOKEN_SCOPE_HINT_KEYS,
  TOKEN_SCOPE_KEYS,
  TOKEN_SCOPES,
  type TokenScope,
} from "./token-scopes.ts";

const FORM_ID = "org-access-token-form";
const NAME_ID = "org-access-token-name";

export type TokenDraft = {
  readonly account: { readonly id: string; readonly name: string } | null;
  readonly name: string;
  readonly scope: TokenScope;
  readonly days: number;
};

type NewTokenDialogProps = {
  readonly draft: TokenDraft | null;
  readonly busy: boolean;
  readonly invalid: boolean;
  readonly notice: Notice | null;
  readonly onChange: (draft: TokenDraft) => void;
  readonly onCreate: () => void;
  readonly onClose: () => void;
};

export function NewTokenDialog(
  { draft, busy, invalid, notice, onChange, onCreate, onClose }:
    NewTokenDialogProps,
) {
  const { translate } = useI18n();
  const open = draft !== null;
  useEffect(() => {
    if (open) document.getElementById(NAME_ID)?.focus();
  }, [open]);
  const title = draft?.account
    ? translate("settings.orgAccess.token.newFor", {
      account: draft.account.name,
    })
    : translate("settings.orgAccess.personal.new");
  const nameError = invalid
    ? translate("settings.orgAccess.token.nameRequired")
    : undefined;
  return (
    <AppDialog
      busy={busy}
      data-testid="org-access-token-dialog"
      dismissDisabled={busy}
      footer={
        <>
          <Button
            className="pointer-coarse:h-11"
            data-testid="org-access-token-cancel"
            disabled={busy}
            onClick={onClose}
            type="button"
            variant="ghost"
          >
            {translate("settings.orgAccess.cancel")}
          </Button>
          <LoadingButton
            data-testid="org-access-token-create"
            form={FORM_ID}
            loading={busy}
            type="submit"
          >
            {translate("settings.orgAccess.token.create")}
          </LoadingButton>
        </>
      }
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      title={title}
    >
      {draft === null ? null : (
        <form
          aria-label={title}
          className="flex flex-col gap-4"
          data-testid={FORM_ID}
          id={FORM_ID}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onCreate();
          }}
        >
          <FormField
            error={nameError}
            htmlFor={NAME_ID}
            label={translate("settings.orgAccess.token.name")}
          >
            <Input
              aria-describedby={fieldDescription(NAME_ID, nameError, undefined)}
              aria-invalid={invalid || undefined}
              autoComplete="off"
              id={NAME_ID}
              name="tokenName"
              onChange={(event) =>
                onChange({ ...draft, name: event.target.value })}
              type="text"
              value={draft.name}
            />
          </FormField>
          <SelectField
            hint={`${translate(TOKEN_SCOPE_HINT_KEYS[draft.scope])} ${
              translate("settings.orgAccess.tokenScope.neverAdds")
            }`}
            label={translate("settings.orgAccess.token.scope")}
            onChange={(event) => {
              const scope = event.target.value;
              if (isTokenScope(scope)) onChange({ ...draft, scope });
            }}
            options={TOKEN_SCOPES.map((value) => ({
              value,
              label: translate(TOKEN_SCOPE_KEYS[value]),
            }))}
            value={draft.scope}
          />
          <SelectField
            label={translate("settings.orgAccess.token.expires")}
            onChange={(event) =>
              onChange({ ...draft, days: Number(event.target.value) })}
            options={TOKEN_DAYS.map((days) => ({
              value: String(days),
              label: translate("settings.orgAccess.token.days", { days }),
            }))}
            value={String(draft.days)}
          />
          {notice
            ? <NoticeBanner tone={notice.tone}>{notice.text}</NoticeBanner>
            : null}
        </form>
      )}
    </AppDialog>
  );
}
