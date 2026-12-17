import { AppDialog } from "@/components/app-dialog";
import { LoadingButton } from "@/components/loading-button";
import { Notice as NoticeBanner } from "@/components/page-layout";
import { SelectField } from "@/components/select-field";
import { Button } from "@/components/ui/button";
import type {
  AccessBindingRecord,
  Membership,
} from "../../api/access-client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  BINDING_ROLES,
  bindingLine,
  isBindingRole,
  isScopeType,
  type Notice,
  ROLE_KEYS,
  SCOPE_TYPE_KEYS,
  SCOPE_TYPES,
  type ScopeType,
} from "./people-shared.ts";
import type { BindingDraft } from "./use-people-actions.ts";

type ScopedAccessDialogProps = {
  readonly membership: Membership | null;
  readonly name: string;
  readonly busy: boolean;
  readonly bindings: readonly AccessBindingRecord[];
  readonly draft: BindingDraft;
  readonly error: string | null;
  readonly notice: Notice | null;
  readonly resourceName: (type: string, id: string) => string;
  readonly resourceOptions: (
    type: ScopeType,
  ) => readonly { value: string; label: string }[];
  readonly onDraft: (draft: BindingDraft) => void;
  readonly onAdd: () => void;
  readonly onRemove: (binding: AccessBindingRecord) => void;
  readonly onClose: () => void;
  readonly onDismissNotice: () => void;
};

export function ScopedAccessDialog(props: ScopedAccessDialogProps) {
  const { translate } = useI18n();
  const { membership, draft } = props;
  return (
    <AppDialog
      busy={props.busy}
      data-testid="org-access-scoped-dialog"
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
      open={membership !== null}
      title={translate("settings.orgAccess.member.scopedTitle")}
    >
      {membership === null ? null : (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            {translate("settings.orgAccess.member.scopedFor", {
              name: props.name,
            })}
          </p>
          {props.notice
            ? (
              <NoticeBanner
                data-testid="org-access-notice"
                dismiss={{
                  label: translate("core.actions.dismiss"),
                  onDismiss: props.onDismissNotice,
                }}
                tone={props.notice.tone}
              >
                {props.notice.text}
              </NoticeBanner>
            )
            : null}
          <p className="text-sm text-muted-foreground">
            {translate("settings.orgAccess.binding.help")}
          </p>
          {props.bindings.map((binding) => (
            <div
              className="flex flex-wrap items-center justify-between gap-2"
              data-testid={`org-access-edit-binding-${binding.id}`}
              key={binding.id}
            >
              <p className="min-w-0 text-sm break-words">
                {bindingLine(translate, binding, props.resourceName)}
              </p>
              <Button
                aria-label={`${
                  translate("settings.orgAccess.binding.remove")
                } ${props.resourceName(binding.scopeType, binding.scopeId)}`}
                className="text-destructive pointer-coarse:h-11"
                disabled={props.busy}
                onClick={() => props.onRemove(binding)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {translate("settings.orgAccess.binding.remove")}
              </Button>
            </div>
          ))}
          <SelectField
            label={translate("settings.orgAccess.binding.role")}
            onChange={(event) => {
              const role = event.target.value;
              if (isBindingRole(role)) props.onDraft({ ...draft, role });
            }}
            options={BINDING_ROLES.map((role) => ({
              value: role,
              label: translate(ROLE_KEYS[role]),
            }))}
            value={draft.role}
          />
          <SelectField
            label={translate("settings.orgAccess.binding.type")}
            onChange={(event) => {
              const type = event.target.value;
              if (isScopeType(type)) {
                props.onDraft({ ...draft, type, scopeId: "" });
              }
            }}
            options={SCOPE_TYPES.map((type) => ({
              value: type,
              label: translate(SCOPE_TYPE_KEYS[type]),
            }))}
            value={draft.type}
          />
          <SelectField
            error={props.error ?? undefined}
            label={translate("settings.orgAccess.binding.resource")}
            onChange={(event) =>
              props.onDraft({ ...draft, scopeId: event.target.value })}
            options={[
              {
                value: "",
                label: translate("settings.orgAccess.binding.choose"),
              },
              ...props.resourceOptions(draft.type),
            ]}
            value={draft.scopeId}
          />
          <div className="flex justify-end">
            <LoadingButton
              data-testid="org-access-binding-add"
              loading={props.busy}
              onClick={props.onAdd}
              type="button"
            >
              {translate("settings.orgAccess.binding.add")}
            </LoadingButton>
          </div>
        </div>
      )}
    </AppDialog>
  );
}
