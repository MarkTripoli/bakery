import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../../shell/shell-slots.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import { ConnectedAppsPanel } from "./ConnectedAppsPanel.tsx";
import { InvitationsPanel } from "./InvitationsPanel.tsx";
import { InviteDialog } from "./InviteDialog.tsx";
import { MembersPanel } from "./MembersPanel.tsx";
import { roleLabel, type ScopeType } from "./people-shared.ts";
import { ScopedAccessDialog } from "./ScopedAccessDialog.tsx";
import { usePeopleActions } from "./use-people-actions.ts";
import { usePeopleData } from "./use-people-data.ts";

export function PeoplePage(
  { tab = "members" }: { readonly tab?: "members" | "invitations" },
) {
  const navigate = useNavigate();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const refuses = useAccessRefusal();
  const offline = useOffline();
  const data = usePeopleData();
  const actions = usePeopleActions(data);
  const {
    access,
    applications,
    bindings,
    invitations,
    isAdmin,
    members,
    organizationId,
    principals,
    repositories,
    restoring,
  } = data;

  const loading = organizationId === null ? restoring : access.isPending;
  const waitingOffline = loading && offline;
  const refused = !loading &&
    [access, members].some((query) => query.isError && refuses(query.error));
  const forbidden = !loading && organizationId !== null &&
    (access.isError || (access.data !== undefined && !isAdmin));
  const loadQueries = [
    members,
    invitations,
    principals,
    bindings,
    applications,
    repositories,
  ];
  const failed = loadQueries.some((query) => query.isError);
  const ready = !loading && !forbidden && !refused && !failed;
  const membersPending = data.enabled &&
    [members, bindings, principals].some((query) => query.isPending);
  const invitationsPending = data.enabled && invitations.isPending;
  const organizationName = data.organization.data?.name ?? "";
  const reloadAll = () => {
    void access.refetch();
    for (const query of loadQueries) void query.refetch();
  };

  const skeleton = (testId: string) => (
    <LoadingArea page>
      <UI.Panel>
        <UI.Stack
          aria-busy="true"
          aria-label={translate("settings.orgAccess.loading")}
          data-testid={testId}
          gap="standard"
          role="status"
        >
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </UI.Panel>
    </LoadingArea>
  );

  const inviteAction = (
    <UI.Button
      data-testid="org-access-invite"
      onClick={actions.openInvite}
      type="button"
    >
      {translate("settings.orgAccess.invite.action")}
    </UI.Button>
  );

  const notice = actions.notice && actions.scopedFor === null
    ? (
      <UI.InlineNotice
        data-testid="org-access-notice"
        onDismiss={() => actions.setNotice(null)}
        tone={actions.notice.tone}
      >
        {actions.notice.text}
      </UI.InlineNotice>
    )
    : null;

  const membersBody = membersPending
    ? (
      <LoadingArea>
        <UI.Stack
          aria-busy="true"
          aria-label={translate("settings.orgAccess.regionLoading")}
          data-testid="org-access-members-loading"
          gap="standard"
          role="status"
        >
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    )
    : data.humans.length === 0
    ? (
      <UI.EmptyState
        layout="centered"
        title={translate("settings.orgAccess.members.none")}
      />
    )
    : (
      <MembersPanel
        bindingsOf={data.bindingsOf}
        busy={actions.busy}
        myPrincipalId={data.myPrincipalId}
        nameOf={data.nameOf}
        onRemove={(membership) =>
          actions.setConfirm({
            kind: "removeMember",
            membership,
            name: data.nameOf(membership.principalId),
          })}
        onRole={(membership, role) => void actions.changeRole(membership, role)}
        onScoped={actions.openScoped}
        phone={phone}
        resourceName={data.resourceName}
        rows={data.humans}
      />
    );

  const invitationsBody = invitationsPending
    ? (
      <LoadingArea>
        <UI.Stack
          aria-busy="true"
          aria-label={translate("settings.orgAccess.regionLoading")}
          data-testid="org-access-invitations-loading"
          gap="standard"
          role="status"
        >
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    )
    : data.pendingInvitations.length === 0
    ? (
      <UI.EmptyState
        data-testid="org-access-invite-empty"
        description={translate("settings.orgAccess.invitations.emptyHelp")}
        layout="centered"
        title={translate("settings.orgAccess.invitations.none")}
      />
    )
    : (
      <InvitationsPanel
        busy={actions.busy}
        nameOf={data.nameOf}
        onCancel={(invitation) =>
          actions.setConfirm({ kind: "cancelInvitation", invitation })}
        phone={phone}
        rows={data.pendingInvitations}
      />
    );

  const listPadding = (pending: boolean, count: number) =>
    pending || count === 0 ? "padded" : "flush";

  const content = tab === "invitations"
    ? (
      <UI.Panel
        data-testid="org-access-invitations"
        padding={listPadding(
          invitationsPending,
          data.pendingInvitations.length,
        )}
      >
        {invitationsBody}
      </UI.Panel>
    )
    : (
      <>
        <UI.Panel
          data-testid="org-access-members"
          padding={listPadding(membersPending, data.humans.length)}
        >
          {membersBody}
        </UI.Panel>
        <UI.Text variant="muted">
          {translate("settings.orgAccess.help.role")}
        </UI.Text>
        <ConnectedAppsPanel
          busy={actions.busy}
          onRevoke={(client) =>
            actions.setConfirm({
              kind: "revokeClient",
              id: client.id,
              name: client.clientName,
            })}
          phone={phone}
          query={data.clients}
          rows={data.myClients}
        />
      </>
    );

  const tabs = (
    <UI.Tabs
      aria-label={translate("settings.orgAccess.title")}
      onSelect={(id) =>
        void navigate({
          to: id === "invitations"
            ? "/settings/organization/access/invitations"
            : "/settings/organization/access",
        })}
      selectedId={tab}
      tabs={[
        {
          id: "members",
          label: translate("settings.orgAccess.tab.members"),
          content: null,
        },
        {
          id: "invitations",
          label: data.pendingInvitations.length > 0
            ? translate("settings.orgAccess.tab.invitationsCount", {
              count: data.pendingInvitations.length,
            })
            : translate("settings.orgAccess.tab.invitations"),
          content: null,
        },
      ]}
      variant="route"
    />
  );

  const body = waitingOffline
    ? <OfflineRead page />
    : loading
    ? skeleton("org-access-loading")
    : refused
    ? (
      <UI.Panel>
        <NoAccess page={translate("settings.orgAccess.title")} />
      </UI.Panel>
    )
    : forbidden
    ? (
      <UI.Panel data-testid="org-access-forbidden">
        <UI.EmptyState
          description={translate("settings.orgAccess.forbidden")}
          layout="centered"
          title={translate("settings.orgAccess.forbiddenTitle")}
          variant="filtered"
        />
      </UI.Panel>
    )
    : failed
    ? (
      <UI.Panel data-testid="org-access-error">
        <UI.ErrorState
          action={
            <UI.Button onClick={reloadAll} type="button" variant="secondary">
              {translate("settings.orgAccess.error.retry")}
            </UI.Button>
          }
          description={members.isError
            ? translate("settings.orgAccess.error.membersDescription")
            : translate("settings.orgAccess.error.description")}
          title={members.isError
            ? translate("settings.orgAccess.error.membersTitle")
            : translate("settings.orgAccess.error.title")}
        />
      </UI.Panel>
    )
    : (
      <UI.Stack gap="standard">
        {tabs}
        {notice}
        {content}
      </UI.Stack>
    );

  const confirm = actions.confirm;
  const confirmCopy = (() => {
    if (confirm === null) return null;
    switch (confirm.kind) {
      case "removeMember":
        return {
          title: translate("settings.orgAccess.confirm.removeMember.title", {
            name: confirm.name,
            organization: organizationName,
          }),
          body: translate("settings.orgAccess.confirm.removeMember.body"),
          action: translate("settings.orgAccess.member.remove"),
        };
      case "cancelInvitation":
        return {
          title: translate(
            "settings.orgAccess.confirm.cancelInvitation.title",
            { email: confirm.invitation.email },
          ),
          body: translate("settings.orgAccess.confirm.cancelInvitation.body"),
          dismiss: translate("settings.orgAccess.invitation.keep"),
          action: translate("settings.orgAccess.invitation.cancelLong"),
        };
      case "removeBinding":
        return {
          title: translate("settings.orgAccess.confirm.removeBinding.title", {
            name: confirm.name,
          }),
          body: translate("settings.orgAccess.confirm.removeBinding.body"),
          action: translate("settings.orgAccess.binding.remove"),
        };
      case "revokeClient":
        return {
          title: translate("settings.orgAccess.confirm.revokeClient.title", {
            name: confirm.name,
          }),
          body: translate("settings.orgAccess.confirm.revokeClient.body"),
          action: translate("settings.orgAccess.client.revoke"),
        };
      case "changeOwnRole":
        return {
          title: translate("settings.orgAccess.confirm.changeOwnRole.title"),
          body: translate("settings.orgAccess.confirm.changeOwnRole.body", {
            role: roleLabel(translate, confirm.membership.role),
          }),
          action: translate("settings.orgAccess.confirm.changeOwnRole.action"),
        };
    }
  })();

  const resourceOptions = (type: ScopeType) =>
    (type === "application"
      ? applications.data?.items ?? []
      : repositories.data?.items ?? []).map((item) => ({
        value: item.id,
        label: item.name,
      }));

  const scopedFor = actions.scopedFor;

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <UI.Breadcrumbs
          aria-label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            { label: translate("settings.orgAccess.title") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="org-access" variant="wide">
        <UI.PageHeader
          actions={ready ? inviteAction : undefined}
          description={ready
            ? translate("settings.orgAccess.description", {
              organization: organizationName,
            })
            : undefined}
          flush
          heroActions
          title={translate("settings.orgAccess.title")}
          variant="list"
        />
        {body}
      </UI.SettingsContent>
      <InviteDialog
        busy={actions.busy}
        draft={actions.invite}
        error={actions.inviteError}
        onChange={actions.setInvite}
        onClose={actions.closeInvite}
        onSend={() => void actions.sendInvitation()}
        open={actions.inviting}
      />
      <ScopedAccessDialog
        bindings={scopedFor === null
          ? []
          : data.bindingsOf(scopedFor.principalId)}
        busy={actions.busy}
        draft={actions.bindingDraft}
        error={actions.scopedError}
        membership={scopedFor}
        name={scopedFor === null ? "" : data.nameOf(scopedFor.principalId)}
        notice={actions.notice}
        onAdd={() => void actions.addBinding()}
        onClose={() => actions.setScopedFor(null)}
        onDismissNotice={() => actions.setNotice(null)}
        onDraft={actions.setBindingDraft}
        onRemove={(binding) =>
          actions.setConfirm({
            kind: "removeBinding",
            binding,
            name: data.resourceName(binding.scopeType, binding.scopeId),
          })}
        resourceName={data.resourceName}
        resourceOptions={resourceOptions}
      />
      <UI.AlertDialog
        cancelAction={
          <UI.Button
            onClick={() => actions.setConfirm(null)}
            type="button"
            variant="quiet"
          >
            {confirmCopy && "dismiss" in confirmCopy
              ? confirmCopy.dismiss
              : translate("settings.orgAccess.cancel")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            data-testid="org-access-confirm-action"
            loading={actions.busy}
            onClick={() => void actions.runConfirmed()}
            type="button"
            variant="destructive"
          >
            {confirmCopy?.action ?? ""}
          </UI.Button>
        }
        data-testid="org-access-confirm"
        onOpenChange={(open) => {
          if (!open) actions.setConfirm(null);
        }}
        open={confirm !== null}
        state={actions.busy ? "confirming" : "open"}
        title={confirmCopy?.title ?? ""}
      >
        {confirmCopy?.body}
      </UI.AlertDialog>
    </>
  );
}
