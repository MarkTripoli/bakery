import { useId } from "react";
import * as UI from "@bakery/ui";
import type {
  AccessBindingRecord,
  Membership,
} from "../../api/access-client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { AccountMenu } from "../AccountMenu.tsx";
import {
  bindingLine,
  isRole,
  type Role,
  ROLE_KEYS,
  roleLabel,
  ROLES,
} from "./people-shared.ts";

type MembersPanelProps = {
  readonly rows: readonly Membership[];
  readonly phone: boolean;
  readonly busy: boolean;
  readonly myPrincipalId: string | null;
  readonly nameOf: (principalId: string) => string;
  readonly bindingsOf: (principalId: string) => AccessBindingRecord[];
  readonly resourceName: (type: string, id: string) => string;
  readonly onRole: (membership: Membership, role: Role) => void;
  readonly onRemove: (membership: Membership) => void;
  readonly onScoped: (membership: Membership) => void;
};

export function MembersPanel(props: MembersPanelProps) {
  const { translate } = useI18n();
  const { rows, phone, busy, myPrincipalId, nameOf } = props;
  const isMe = (membership: Membership) =>
    membership.principalId === myPrincipalId;
  const selfHintId = useId();
  const selfHint = (membership: Membership) =>
    isMe(membership)
      ? (
        <UI.Text
          id={selfHintId}
          variant="hint"
        >
          {translate("settings.orgAccess.member.removeSelf")}
        </UI.Text>
      )
      : null;

  const appliesTo = (membership: Membership) => {
    const own = props.bindingsOf(membership.principalId);
    const guest = membership.role === "guest";
    const lead = guest && own.length === 0
      ? translate("settings.orgAccess.scope.guestOnly")
      : guest
      ? null
      : translate("settings.orgAccess.scope.all");
    return { own, lead, guestWithoutScope: guest && own.length === 0 };
  };

  const tags = (membership: Membership) => (
    <>
      {isMe(membership)
        ? <UI.Badge>{translate("settings.orgAccess.member.you")}</UI.Badge>
        : null}
      {membership.status === "inactive"
        ? <UI.Badge>{translate("settings.orgAccess.member.inactive")}</UI.Badge>
        : null}
    </>
  );

  const identity = (membership: Membership) => {
    const name = nameOf(membership.principalId);
    return (
      <UI.Inline gap="compact">
        <UI.Identity
          avatar={{ alt: name, size: "small" }}
          name={name}
          showType={false}
          type="person"
        />
        {tags(membership)}
      </UI.Inline>
    );
  };

  const appliesCell = (membership: Membership) => {
    const { own, lead, guestWithoutScope } = appliesTo(membership);
    return (
      <UI.Stack gap="compact">
        {lead === null ? null : (
          <UI.Inline gap="compact">
            <span>{lead}</span>
            {guestWithoutScope
              ? (
                <UI.HelpTip label={lead}>
                  {translate("settings.orgAccess.member.guestHelp")}
                </UI.HelpTip>
              )
              : null}
          </UI.Inline>
        )}
        {own.map((binding) => (
          <span key={binding.id}>
            {bindingLine(translate, binding, props.resourceName)}
          </span>
        ))}
      </UI.Stack>
    );
  };

  const roleControl = (membership: Membership) => {
    const name = nameOf(membership.principalId);
    if (membership.role === null) {
      return <span>{roleLabel(translate, null)}</span>;
    }
    return (
      <UI.Combobox
        data-testid={`org-access-role-${membership.id}`}
        disabled={busy}
        label={translate("settings.orgAccess.member.roleFor", { name })}
        labelHidden
        onChange={(event) => {
          const role = event.target.value;
          if (isRole(role)) props.onRole(membership, role);
        }}
        options={ROLES.map((role) => ({
          value: role,
          label: translate(ROLE_KEYS[role]),
        }))}
        value={membership.role}
        width="short"
      />
    );
  };

  const removeButton = (membership: Membership) => {
    const name = nameOf(membership.principalId);
    return (
      <UI.Button
        aria-label={translate("settings.orgAccess.member.removeNamed", {
          name,
        })}
        data-testid={`org-access-member-remove-${membership.id}`}
        disabled={busy}
        onClick={() => props.onRemove(membership)}
        type="button"
        variant="destructive-quiet"
      >
        {translate("settings.orgAccess.member.remove")}
      </UI.Button>
    );
  };

  const selfRemoveSlot = () => (
    <>
      <UI.Button
        aria-describedby={selfHintId}
        data-testid="org-access-member-remove-self"
        disabled
        title={translate("settings.orgAccess.member.removeSelf")}
        type="button"
        variant="destructive-quiet"
      >
        {translate("settings.orgAccess.member.remove")}
      </UI.Button>
      <UI.VisuallyHidden id={selfHintId}>
        {translate("settings.orgAccess.member.removeSelf")}
      </UI.VisuallyHidden>
    </>
  );

  const appsButton = (membership: Membership) => (
    <UI.Button
      aria-label={translate("settings.orgAccess.member.scopedNamed", {
        name: nameOf(membership.principalId),
      })}
      data-testid={`org-access-member-scoped-${membership.id}`}
      disabled={busy}
      onClick={() => props.onScoped(membership)}
      type="button"
      variant="quiet"
    >
      {translate("settings.orgAccess.member.scopedAccess")}
    </UI.Button>
  );

  const moreMenu = (membership: Membership) => {
    const name = nameOf(membership.principalId);
    const items = [
      {
        id: "scoped",
        label: translate("settings.orgAccess.member.scopedAccess"),
        disabled: busy,
      },
      {
        id: "remove",
        label: translate("settings.orgAccess.member.remove"),
        disabled: busy || isMe(membership),
        tone: "danger" as const,
      },
    ];
    return (
      <AccountMenu
        items={items}
        label={translate("settings.orgAccess.member.moreNamed", { name })}
        onSelect={(id) =>
          id === "remove"
            ? props.onRemove(membership)
            : props.onScoped(membership)}
        trigger={
          <>
            {translate("settings.orgAccess.member.more")}
            <UI.VisuallyHidden>
              {translate("settings.orgAccess.member.moreAbout", { name })}
            </UI.VisuallyHidden>
          </>
        }
      />
    );
  };

  if (phone) {
    return (
      <UI.Stack
        aria-label={translate("settings.orgAccess.members.heading")}
        gap="none"
        role="list"
      >
        {rows.map((membership) => (
          <div
            aria-describedby={isMe(membership) ? selfHintId : undefined}
            data-testid={`org-access-member-${membership.id}`}
            key={membership.id}
            role="listitem"
          >
            <UI.StackedRow title={identity(membership)}>
              {appliesCell(membership)}
              <UI.Inline gap="compact">
                {roleControl(membership)}
                {moreMenu(membership)}
              </UI.Inline>
              {selfHint(membership)}
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    );
  }

  return (
    <UI.DataTable<Membership>
      caption={translate("settings.orgAccess.members.heading")}
      captionHidden
      columns={[
        {
          id: "member",
          header: translate("settings.orgAccess.column.member"),
          cell: identity,
        },
        {
          id: "appliesTo",
          header: translate("settings.orgAccess.column.appliesTo"),
          cell: appliesCell,
        },
        {
          id: "role",
          header: translate("settings.orgAccess.column.role"),
          cell: roleControl,
        },
        {
          id: "actions",
          header: translate("settings.orgAccess.column.actions"),
          align: "end",
          width: "36%",
          cell: (membership) => (
            <UI.Inline gap="compact" variant="end">
              {isMe(membership) ? selfRemoveSlot() : removeButton(membership)}
              {appsButton(membership)}
            </UI.Inline>
          ),
        },
      ]}
      getRowAttributes={(membership) => ({
        "data-testid": `org-access-member-${membership.id}`,
      })}
      getRowKey={(membership) => membership.id}
      rowSize="double"
      rows={[...rows]}
      state="ready"
      variant="ruled"
    />
  );
}
