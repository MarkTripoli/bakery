import { useEffect } from "react";
import { AppDialog } from "@/components/app-dialog";
import { FormField, fieldDescription } from "@/components/form-field";
import { LoadingButton } from "@/components/loading-button";
import { Notice as NoticeBanner } from "@/components/page-layout";
import { SelectField } from "@/components/select-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
    <AppDialog
      busy={busy}
      data-testid="org-access-account-dialog"
      dismissDisabled={busy}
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
            form={FORM_ID}
            loading={busy}
            type="submit"
          >
            {translate("settings.orgAccess.account.create")}
          </LoadingButton>
        </>
      }
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
      title={translate("settings.orgAccess.account.new")}
    >
      {draft === null ? null : (
        <form
          aria-label={translate("settings.orgAccess.account.new")}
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
            error={error}
            htmlFor={NAME_ID}
            label={translate("settings.orgAccess.account.name")}
          >
            <Input
              aria-describedby={fieldDescription(NAME_ID, error, undefined)}
              aria-invalid={invalid || undefined}
              autoComplete="off"
              id={NAME_ID}
              name="name"
              onChange={(event) =>
                onChange({ ...draft, name: event.target.value })}
              type="text"
              value={draft.name}
            />
          </FormField>
          <SelectField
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
            ? <NoticeBanner tone={notice.tone}>{notice.text}</NoticeBanner>
            : null}
        </form>
      )}
    </AppDialog>
  );
}
