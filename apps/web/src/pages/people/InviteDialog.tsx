import { useEffect } from "react";
import { AppDialog } from "@/components/app-dialog";
import { FormField, fieldDescription } from "@/components/form-field";
import { LoadingButton } from "@/components/loading-button";
import { SelectField } from "@/components/select-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
    <AppDialog
      busy={busy}
      data-testid="org-access-invite-dialog"
      footer={
        <>
          <Button
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={onClose}
            type="button"
            variant="ghost"
          >
            {translate("settings.orgAccess.cancel")}
          </Button>
          <LoadingButton
            data-testid="org-access-invite-send"
            form={FORM_ID}
            loading={busy}
            type="submit"
          >
            {translate("settings.orgAccess.invite.send")}
          </LoadingButton>
        </>
      }
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      title={translate("settings.orgAccess.invite.title")}
    >
      <form
        aria-label={translate("settings.orgAccess.invite.title")}
        className="flex flex-col gap-4"
        data-testid={FORM_ID}
        id={FORM_ID}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <FormField
          error={error ?? undefined}
          htmlFor={EMAIL_ID}
          label={translate("settings.orgAccess.invite.email")}
        >
          <Input
            aria-describedby={fieldDescription(EMAIL_ID, error, undefined)}
            aria-invalid={error !== null || undefined}
            autoComplete="off"
            id={EMAIL_ID}
            name="email"
            onChange={(event) =>
              onChange({ ...draft, email: event.target.value })}
            type="email"
            value={draft.email}
          />
        </FormField>
        <SelectField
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
      </form>
    </AppDialog>
  );
}
