import * as UI from "@bakery/ui";
import type {
  AccessBindingRecord,
  Membership,
} from "../../api/access-client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  BINDING_ROLES,
  type BindingRole,
  ROLE_KEYS,
  type Role,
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
  readonly notice:
    | { tone: "success" | "error" | "warning"; text: string }
    | null;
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
  const roleName = (role: string) =>
    ROLE_KEYS[role as Role] ? translate(ROLE_KEYS[role as Role]) : role;
  return (
    <UI.Dialog
      data-testid="org-access-scoped-dialog"
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
      open={membership !== null}
      state={props.busy ? "submitting" : "open"}
      title={translate("settings.orgAccess.member.scopedTitle")}
      variant="form"
    >
      {membership === null ? null : (
        <UI.Stack gap="standard">
          <UI.Text variant="muted">
            {translate("settings.orgAccess.member.scopedFor", {
              name: props.name,
            })}
          </UI.Text>
          {props.notice
            ? (
              <UI.InlineNotice
                data-testid="org-access-notice"
                onDismiss={props.onDismissNotice}
                tone={props.notice.tone}
              >
                {props.notice.text}
              </UI.InlineNotice>
            )
            : null}
          <UI.Text variant="muted">
            {translate("settings.orgAccess.binding.help")}
          </UI.Text>
          {props.bindings.map((binding) => (
            <UI.Inline
              data-testid={`org-access-edit-binding-${binding.id}`}
              gap="compact"
              key={binding.id}
              variant="between"
            >
              <UI.Text>
                {`${
                  translate(SCOPE_TYPE_KEYS[binding.scopeType as ScopeType])
                } · ${roleName(binding.roleKey)} · ${
                  props.resourceName(binding.scopeType, binding.scopeId)
                }`}
              </UI.Text>
              <UI.Button
                aria-label={`${
                  translate("settings.orgAccess.binding.remove")
                } ${props.resourceName(binding.scopeType, binding.scopeId)}`}
                disabled={props.busy}
                onClick={() => props.onRemove(binding)}
                type="button"
                variant="destructive-quiet"
              >
                {translate("settings.orgAccess.binding.remove")}
              </UI.Button>
            </UI.Inline>
          ))}
          <UI.Combobox
            label={translate("settings.orgAccess.binding.role")}
            onChange={(event) =>
              props.onDraft({
                ...draft,
                role: event.target.value as BindingRole,
              })}
            options={BINDING_ROLES.map((role) => ({
              value: role,
              label: translate(ROLE_KEYS[role]),
            }))}
            value={draft.role}
          />
          <UI.Combobox
            label={translate("settings.orgAccess.binding.type")}
            onChange={(event) =>
              props.onDraft({
                ...draft,
                type: event.target.value as ScopeType,
                scopeId: "",
              })}
            options={SCOPE_TYPES.map((type) => ({
              value: type,
              label: translate(SCOPE_TYPE_KEYS[type]),
            }))}
            value={draft.type}
          />
          <UI.Combobox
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
          <UI.Inline gap="compact" variant="end">
            <UI.Button
              data-testid="org-access-binding-add"
              loading={props.busy}
              onClick={props.onAdd}
              type="button"
              variant="secondary"
            >
              {translate("settings.orgAccess.binding.add")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      )}
    </UI.Dialog>
  );
}
