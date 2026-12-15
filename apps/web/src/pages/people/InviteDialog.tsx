import { useEffect } from "react";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { InviteDraft } from "./use-people-actions.ts";
import { isRole, ROLE_KEYS, ROLES } from "./people-shared.ts";

const FORM_ID = "org-access-invite-form";
const EMAIL_ID = "org-access-invite-email";

type InviteDialogProps = {
  readonly open: boolean;
  readonly busy: boolean;
  readonly draft: InviteDraft;
  readonly error: string | null;
  readonly onChange: (draft: InviteDraft) => void;
  readonly onSend: () => void;
  readonly onClose: () => void;
};

export function InviteDialog(
  { open, busy, draft, error, onChange, onSend, onClose }: InviteDialogProps,
) {
  const { translate } = useI18n();
  useEffect(() => {
    if (open) document.getElementById(EMAIL_ID)?.focus();
  }, [open]);
  return (
    <UI.Dialog
      data-testid="org-access-invite-dialog"
      footer={
        <UI.Inline gap="compact" variant="end">
          <UI.Button
            disabled={busy}
            onClick={onClose}
            type="button"
            variant="quiet"
          >
            {translate("settings.orgAccess.cancel")}
          </UI.Button>
          <UI.Button
            data-testid="org-access-invite-send"
            form={FORM_ID}
            loading={busy}
            type="submit"
          >
            {translate("settings.orgAccess.invite.send")}
          </UI.Button>
        </UI.Inline>
      }
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      state={busy ? "submitting" : error ? "error" : "open"}
      title={translate("settings.orgAccess.invite.title")}
      variant="form"
    >
      <form
        aria-label={translate("settings.orgAccess.invite.title")}
        data-testid={FORM_ID}
        id={FORM_ID}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <UI.Stack gap="standard">
          <UI.Field
            error={error ?? undefined}
            htmlFor={EMAIL_ID}
            label={translate("settings.orgAccess.invite.email")}
            state={error ? "invalid" : "default"}
          >
            <UI.TextInput
              autoComplete="off"
              id={EMAIL_ID}
              invalid={error !== null}
              name="email"
              onChange={(email) => onChange({ ...draft, email })}
              type="email"
              value={draft.email}
            />
          </UI.Field>
          <UI.Combobox
            label={translate("settings.orgAccess.invite.role")}
            onChange={(event) => {
              const role = event.target.value;
              if (isRole(role)) onChange({ ...draft, role });
            }}
            options={ROLES.map((role) => ({
              value: role,
              label: translate(ROLE_KEYS[role]),
            }))}
            value={draft.role}
          />
        </UI.Stack>
      </form>
    </UI.Dialog>
  );
}
