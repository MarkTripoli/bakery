import { useEffect } from "react";
import * as UI from "@bakery/ui";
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
  return (
    <UI.Dialog
      data-testid="org-access-token-dialog"
      dismissDisabled={busy}
      footer={
        <UI.Inline gap="compact" variant="end">
          <UI.Button
            data-testid="org-access-token-create"
            form={FORM_ID}
            loading={busy}
            type="submit"
          >
            {translate("settings.orgAccess.token.create")}
          </UI.Button>
          <UI.Button
            data-testid="org-access-token-cancel"
            disabled={busy}
            onClick={onClose}
            type="button"
            variant="quiet"
          >
            {translate("settings.orgAccess.cancel")}
          </UI.Button>
        </UI.Inline>
      }
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      state={busy ? "submitting" : notice || invalid ? "error" : "open"}
      title={title}
      variant="form"
    >
      {draft === null ? null : (
        <form
          aria-label={title}
          data-testid={FORM_ID}
          id={FORM_ID}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onCreate();
          }}
        >
          <UI.Stack gap="standard">
            <UI.Field
              error={invalid
                ? translate("settings.orgAccess.token.nameRequired")
                : undefined}
              htmlFor={NAME_ID}
              label={translate("settings.orgAccess.token.name")}
              state={invalid ? "invalid" : "default"}
            >
              <UI.TextInput
                autoComplete="off"
                id={NAME_ID}
                invalid={invalid}
                name="tokenName"
                onChange={(name) => onChange({ ...draft, name })}
                type="text"
                value={draft.name}
              />
            </UI.Field>
            <UI.Stack gap="compact">
              <UI.Combobox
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
              <UI.Text variant="hint">
                {`${translate(TOKEN_SCOPE_HINT_KEYS[draft.scope])} ${
                  translate("settings.orgAccess.tokenScope.neverAdds")
                }`}
              </UI.Text>
            </UI.Stack>
            <UI.Combobox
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
              ? (
                <UI.InlineNotice tone={notice.tone}>
                  {notice.text}
                </UI.InlineNotice>
              )
              : null}
          </UI.Stack>
        </form>
      )}
    </UI.Dialog>
  );
}
