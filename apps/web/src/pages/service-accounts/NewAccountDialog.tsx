import { useEffect } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  isRole,
  type Notice,
  ROLE_KEYS,
  ROLES,
  type Role,
} from "../people/people-shared.ts";

const FORM_ID = "org-access-account-form";
const NAME_ID = "org-access-account-name";

export type AccountDraft = {
  readonly name: string;
  readonly role: Role | "none";
};

type NewAccountDialogProps = {
  readonly draft: AccountDraft | null;
  readonly busy: boolean;
  readonly invalid: boolean;
  readonly notice: Notice | null;
  readonly onChange: (draft: AccountDraft) => void;
  readonly onCreate: () => void;
  readonly onClose: () => void;
};

export function NewAccountDialog(
  { draft, busy, invalid, notice, onChange, onCreate, onClose }:
    NewAccountDialogProps,
) {
  const { translate } = useI18n();
  const open = draft !== null;
  useEffect(() => {
    if (open) document.getElementById(NAME_ID)?.focus();
  }, [open]);
  const error = invalid
    ? translate("settings.orgAccess.account.nameRequired")
    : undefined;
  return (
    <UI.Dialog
      data-testid="org-access-account-dialog"
      dismissDisabled={busy}
      footer={
        <UI.Inline gap="compact" variant="end">
          <UI.Button form={FORM_ID} loading={busy} type="submit">
            {translate("settings.orgAccess.account.create")}
          </UI.Button>
          <UI.Button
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
      title={translate("settings.orgAccess.account.new")}
      variant="form"
    >
      {draft === null ? null : (
        <form
          aria-label={translate("settings.orgAccess.account.new")}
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
              error={error}
              htmlFor={NAME_ID}
              label={translate("settings.orgAccess.account.name")}
              state={invalid ? "invalid" : "default"}
            >
              <UI.TextInput
                autoComplete="off"
                id={NAME_ID}
                invalid={invalid}
                name="name"
                onChange={(name) => onChange({ ...draft, name })}
                type="text"
                value={draft.name}
              />
            </UI.Field>
            <UI.Combobox
              label={translate("settings.orgAccess.account.role")}
              onChange={(event) => {
                const role = event.target.value;
                if (role === "none" || isRole(role)) {
                  onChange({ ...draft, role });
                }
              }}
              options={[
                ...ROLES.map((role) => ({
                  value: role,
                  label: translate(ROLE_KEYS[role]),
                })),
                {
                  value: "none",
                  label: translate("settings.orgAccess.role.none"),
                },
              ]}
              value={draft.role}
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
