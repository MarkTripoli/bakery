import { RowItem, RowList } from "@/components/row-list";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Invitation } from "../../api/access-client.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { dayFirstDateLocale, roleLabel } from "./people-shared.ts";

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
  const whenShort = new Intl.DateTimeFormat(dayFirstDateLocale(locale), {
    day: "numeric",
    month: "short",
    timeZone,
  });
  const expires = (invitation: Invitation) =>
    whenShort.format(new Date(invitation.expiresAt));
  const roleOf = (invitation: Invitation) =>
    `${translate("settings.orgAccess.scope.organization")} · ${
      roleLabel(translate, invitation.role)
    }`;
  const sentLine = (invitation: Invitation) => {
    const inviter = nameOf(invitation.inviterPrincipalId);
    const sentBy = inviter === ""
      ? null
      : translate("settings.orgAccess.invitation.sentBy", { name: inviter });
    const expiry = translate("settings.orgAccess.invitation.expires", {
      date: expires(invitation),
    });
    return [sentBy, expiry].filter((part) => part !== null).join(" · ");
  };
  const cancelButton = (invitation: Invitation) => (
    <Button
      aria-label={translate("settings.orgAccess.invitation.cancelNamed", {
        email: invitation.email,
      })}
      className="text-destructive pointer-coarse:h-11"
      data-testid={`org-access-cancel-${invitation.id}`}
      disabled={busy}
      onClick={() => onCancel(invitation)}
      size="sm"
      type="button"
      variant="ghost"
    >
      {translate("settings.orgAccess.invitation.cancelLong")}
    </Button>
  );

  if (phone) {
    return (
      <RowList label={translate("settings.orgAccess.invitations.title")}>
        {rows.map((invitation) => (
          <RowItem
            data-testid={`org-access-invitation-${invitation.id}`}
            key={invitation.id}
            title={invitation.email}
          >
            <p className="text-xs text-muted-foreground">
              {roleOf(invitation)}
            </p>
            <p className="text-xs text-muted-foreground">
              {sentLine(invitation)}
            </p>
            <div className="flex flex-wrap gap-2">
              {cancelButton(invitation)}
            </div>
          </RowItem>
        ))}
      </RowList>
    );
  }

  return (
    <Table>
      <TableCaption className="sr-only">
        {translate("settings.orgAccess.invitations.title")}
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{translate("settings.orgAccess.column.email")}</TableHead>
          <TableHead>{translate("settings.orgAccess.column.role")}</TableHead>
          <TableHead>{translate("settings.orgAccess.column.sentBy")}</TableHead>
          <TableHead>
            {translate("settings.orgAccess.column.expires")}
          </TableHead>
          <TableHead className="text-right">
            {translate("settings.orgAccess.column.actions")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((invitation) => (
          <TableRow
            data-testid={`org-access-invitation-${invitation.id}`}
            key={invitation.id}
          >
            <TableCell className="whitespace-normal break-all">
              {invitation.email}
            </TableCell>
            <TableCell>{roleOf(invitation)}</TableCell>
            <TableCell className="whitespace-normal">
              {nameOf(invitation.inviterPrincipalId) ||
                translate("settings.orgAccess.invitation.inviterUnknown")}
            </TableCell>
            <TableCell>{expires(invitation)}</TableCell>
            <TableCell className="text-right">
              {cancelButton(invitation)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
