import { MoreHorizontalIcon } from "lucide-react";
import { useId } from "react";
import { HelpTip } from "@/components/help-tip";
import { PersonIdentity } from "@/components/person-identity";
import { RowItem, RowList } from "@/components/row-list";
import { SelectField } from "@/components/select-field";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
        <p id={selfHintId} className="text-xs text-muted-foreground">
          {translate("settings.orgAccess.member.removeSelf")}
        </p>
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
        ? (
          <Badge variant="secondary">
            {translate("settings.orgAccess.member.you")}
          </Badge>
        )
        : null}
      {membership.status === "inactive"
        ? (
          <Badge variant="outline">
            {translate("settings.orgAccess.member.inactive")}
          </Badge>
        )
        : null}
    </>
  );

  const identity = (membership: Membership) => (
    <span className="flex min-w-0 items-center gap-2 [&>[data-slot=badge]]:shrink-0">
      <PersonIdentity name={nameOf(membership.principalId)} />
      {tags(membership)}
    </span>
  );

  const appliesLine = (membership: Membership) => {
    const { own, lead, guestWithoutScope } = appliesTo(membership);
    const text = [
      ...(lead === null ? [] : [lead]),
      ...own.map((binding) =>
        bindingLine(translate, binding, props.resourceName)
      ),
    ].join(", ");
    return (
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate" title={text}>{text}</span>
        {guestWithoutScope && lead !== null
          ? (
            <HelpTip label={lead}>
              {translate("settings.orgAccess.member.guestHelp")}
            </HelpTip>
          )
          : null}
      </span>
    );
  };

  const appliesCell = (membership: Membership) => {
    const { own, lead, guestWithoutScope } = appliesTo(membership);
    return (
      <div className="flex min-w-0 flex-col gap-1 whitespace-normal">
        {lead === null ? null : (
          <span className="flex items-center gap-1">
            <span>{lead}</span>
            {guestWithoutScope
              ? (
                <HelpTip label={lead}>
                  {translate("settings.orgAccess.member.guestHelp")}
                </HelpTip>
              )
              : null}
          </span>
        )}
        {own.map((binding) => (
          <span key={binding.id}>
            {bindingLine(translate, binding, props.resourceName)}
          </span>
        ))}
      </div>
    );
  };

  const roleControl = (membership: Membership, width = "w-40") => {
    const name = nameOf(membership.principalId);
    if (membership.role === null) {
      return <span>{roleLabel(translate, null)}</span>;
    }
    return (
      <SelectField
        className={width}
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
      />
    );
  };

  const moreMenu = (membership: Membership, iconOnly = false) => {
    const name = nameOf(membership.principalId);
    const items = [
      {
        id: "scoped",
        label: translate("settings.orgAccess.member.scopedAccess"),
        disabled: busy,
        testId: `org-access-member-scoped-${membership.id}`,
      },
      {
        id: "remove",
        label: translate("settings.orgAccess.member.remove"),
        disabled: busy || isMe(membership),
        tone: "danger" as const,
        testId: isMe(membership)
          ? "org-access-member-remove-self"
          : `org-access-member-remove-${membership.id}`,
        describedBy: isMe(membership) ? selfHintId : undefined,
        title: isMe(membership)
          ? translate("settings.orgAccess.member.removeSelf")
          : undefined,
      },
    ];
    return (
      <AccountMenu
        compact={iconOnly}
        items={items}
        label={translate("settings.orgAccess.member.moreNamed", { name })}
        onSelect={(id) =>
          id === "remove"
            ? props.onRemove(membership)
            : props.onScoped(membership)}
        trigger={
          <>
            {iconOnly
              ? (
                <>
                  <MoreHorizontalIcon aria-hidden="true" />
                  <span className="sr-only">
                    {translate("settings.orgAccess.member.more")}
                  </span>
                </>
              )
              : translate("settings.orgAccess.member.more")}
            <span className="sr-only">
              {translate("settings.orgAccess.member.moreAbout", { name })}
            </span>
          </>
        }
      />
    );
  };

  if (phone) {
    return (
      <RowList label={translate("settings.orgAccess.members.heading")}>
        {rows.map((membership) => (
          <RowItem
            aria-describedby={isMe(membership) ? selfHintId : undefined}
            data-testid={`org-access-member-${membership.id}`}
            key={membership.id}
            title={identity(membership)}
          >
            {appliesCell(membership)}
            <div className="flex flex-wrap items-center justify-start gap-2">
              {roleControl(membership, "w-fit")}
              {moreMenu(membership)}
            </div>
            {selfHint(membership)}
          </RowItem>
        ))}
      </RowList>
    );
  }

  return (
    <Table>
      <TableCaption className="sr-only">
        {translate("settings.orgAccess.members.heading")}
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead className="w-full min-w-64">
            {translate("settings.orgAccess.column.member")}
          </TableHead>
          <TableHead className="w-56">
            {translate("settings.orgAccess.column.appliesTo")}
          </TableHead>
          <TableHead>{translate("settings.orgAccess.column.role")}</TableHead>
          <TableHead className="w-px text-right whitespace-nowrap">
            {translate("settings.orgAccess.column.actions")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((membership) => (
          <TableRow
            data-testid={`org-access-member-${membership.id}`}
            key={membership.id}
          >
            <TableCell className="max-w-0">
              {identity(membership)}
              {isMe(membership)
                ? (
                  <span className="sr-only" id={selfHintId}>
                    {translate("settings.orgAccess.member.removeSelf")}
                  </span>
                )
                : null}
            </TableCell>
            <TableCell className="max-w-56">
              {appliesLine(membership)}
            </TableCell>
            <TableCell>{roleControl(membership)}</TableCell>
            <TableCell className="text-right">
              {moreMenu(membership, true)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
