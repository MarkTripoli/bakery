import * as UI from "@bakery/ui";
import type { Invitation } from "../../api/access-client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ROLE_KEYS, type Role } from "./people-shared.ts";

type InvitationsPanelProps = {
  readonly rows: readonly Invitation[];
  readonly phone: boolean;
  readonly busy: boolean;
  readonly nameOf: (principalId: string | null) => string;
  readonly onCancel: (invitation: Invitation) => void;
};

export function InvitationsPanel(
  { rows, phone, busy, nameOf, onCancel }: InvitationsPanelProps,
) {
  const { translate, locale, timeZone } = useI18n();
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const whenShort = new Intl.DateTimeFormat(dateLocale, {
    day: "numeric",
    month: "short",
    timeZone,
  });
  const expires = (invitation: Invitation) =>
    whenShort.format(new Date(invitation.expiresAt));
  const roleOf = (invitation: Invitation) =>
    `${translate("settings.orgAccess.scope.organization")} · ${
      ROLE_KEYS[invitation.role as Role]
        ? translate(ROLE_KEYS[invitation.role as Role])
        : invitation.role
    }`;
  const cancelButton = (invitation: Invitation) => (
    <UI.Button
      aria-label={translate("settings.orgAccess.invitation.cancelNamed", {
        email: invitation.email,
      })}
      data-testid={`org-access-cancel-${invitation.id}`}
      disabled={busy}
      onClick={() => onCancel(invitation)}
      type="button"
      variant="destructive-quiet"
    >
      {translate("settings.orgAccess.invitation.cancelLong")}
    </UI.Button>
  );

  if (phone) {
    return (
      <UI.Stack
        aria-label={translate("settings.orgAccess.invitations.title")}
        gap="none"
        role="list"
      >
        {rows.map((invitation) => (
          <div
            data-testid={`org-access-invitation-${invitation.id}`}
            key={invitation.id}
            role="listitem"
          >
            <UI.StackedRow flush title={invitation.email}>
              <UI.Text variant="caption">{roleOf(invitation)}</UI.Text>
              <UI.Text variant="caption">
                {translate("settings.orgAccess.invitation.sentBy", {
                  name: nameOf(invitation.inviterPrincipalId),
                })}
                {" · "}
                {translate("settings.orgAccess.invitation.expires", {
                  date: expires(invitation),
                })}
              </UI.Text>
              {cancelButton(invitation)}
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    );
  }

  return (
    <UI.DataTable<Invitation>
      caption={translate("settings.orgAccess.invitations.title")}
      captionHidden
      columns={[
        {
          id: "email",
          header: translate("settings.orgAccess.column.email"),
          cell: (invitation) => invitation.email,
        },
        {
          id: "role",
          header: translate("settings.orgAccess.column.role"),
          cell: roleOf,
        },
        {
          id: "sentBy",
          header: translate("settings.orgAccess.column.sentBy"),
          cell: (invitation) => nameOf(invitation.inviterPrincipalId),
        },
        {
          id: "expires",
          header: translate("settings.orgAccess.column.expires"),
          cell: expires,
        },
        {
          id: "actions",
          header: translate("settings.orgAccess.column.actions"),
          align: "end",
          cell: cancelButton,
        },
      ]}
      getRowAttributes={(invitation) => ({
        "data-testid": `org-access-invitation-${invitation.id}`,
      })}
      getRowKey={(invitation) => invitation.id}
      rowSize="double"
      rows={[...rows]}
      state="ready"
      variant="ruled"
    />
  );
}
