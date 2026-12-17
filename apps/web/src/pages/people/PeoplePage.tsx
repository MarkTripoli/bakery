import { useNavigate } from "@tanstack/react-router";
import { LoadingButton } from "@/components/loading-button";
import { ConfirmDialog, Notice, Panel } from "@/components/page-layout";
import { SettingsPage } from "@/components/settings/settings-page";
import {
  LoadFailedState,
  LoadingRows,
  NoAccessState,
  NothingHereState,
} from "@/components/states";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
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
      <Panel>
        <div data-testid={testId}>
          <LoadingRows label={translate("settings.orgAccess.loading")} />
        </div>
      </Panel>
    </LoadingArea>
  );

  const regionSkeleton = (testId: string) => (
    <LoadingArea>
      <div data-testid={testId}>
        <LoadingRows label={translate("settings.orgAccess.regionLoading")} />
      </div>
    </LoadingArea>
  );

  const inviteAction = (
    <Button
      className="pointer-coarse:h-11"
      data-testid="org-access-invite"
      onClick={actions.openInvite}
      type="button"
    >
      {translate("settings.orgAccess.invite.action")}
    </Button>
  );

  const notice = actions.notice && actions.scopedFor === null
    ? (
      <Notice
        data-testid="org-access-notice"
        dismiss={{
          label: translate("core.actions.dismiss"),
          onDismiss: () => actions.setNotice(null),
        }}
        tone={actions.notice.tone}
      >
        {actions.notice.text}
      </Notice>
    )
    : null;

  const membersBody = membersPending
    ? regionSkeleton("org-access-members-loading")
    : data.humans.length === 0
    ? (
      <NothingHereState
        size="panel"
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
    ? regionSkeleton("org-access-invitations-loading")
    : data.pendingInvitations.length === 0
    ? (
      <NothingHereState
        data-testid="org-access-invite-empty"
        description={translate("settings.orgAccess.invitations.emptyHelp")}
        size="panel"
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

  const content = tab === "invitations"
    ? <Panel data-testid="org-access-invitations">{invitationsBody}</Panel>
    : (
      <>
        <Panel data-testid="org-access-members">{membersBody}</Panel>
        <p className="text-sm text-muted-foreground">
          {translate("settings.orgAccess.help.role")}
        </p>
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
    <Tabs
      className="gap-4"
      onValueChange={(id) =>
        void navigate({
          to: id === "invitations"
            ? "/settings/organization/access/invitations"
            : "/settings/organization/access",
        })}
      value={tab}
    >
      <TabsList
        aria-label={translate("settings.orgAccess.title")}
        variant="line"
      >
        <TabsTrigger value="members">
          {translate("settings.orgAccess.tab.members")}
        </TabsTrigger>
        <TabsTrigger value="invitations">
          {data.pendingInvitations.length > 0
            ? translate("settings.orgAccess.tab.invitationsCount", {
              count: data.pendingInvitations.length,
            })
            : translate("settings.orgAccess.tab.invitations")}
        </TabsTrigger>
      </TabsList>
      <TabsContent className="flex min-w-0 flex-col gap-4" value={tab}>
        {notice}
        {content}
      </TabsContent>
    </Tabs>
  );

  const body = waitingOffline
    ? <OfflineRead page />
    : loading
    ? skeleton("org-access-loading")
    : refused
    ? (
      <Panel>
        <NoAccess page={translate("settings.orgAccess.title")} />
      </Panel>
    )
    : forbidden
    ? (
      <Panel data-testid="org-access-forbidden">
        <NoAccessState
          description={translate("settings.orgAccess.forbidden")}
          size="panel"
          title={translate("settings.orgAccess.forbiddenTitle")}
        />
      </Panel>
    )
    : failed
    ? (
      <Panel data-testid="org-access-error">
        <LoadFailedState
          size="panel"
          action={{
            label: translate("settings.orgAccess.error.retry"),
            onClick: reloadAll,
          }}
          description={members.isError
            ? translate("settings.orgAccess.error.membersDescription")
            : translate("settings.orgAccess.error.description")}
          title={members.isError
            ? translate("settings.orgAccess.error.membersTitle")
            : translate("settings.orgAccess.error.title")}
        />
      </Panel>
    )
    : (
      <div className="flex min-w-0 flex-col gap-4">
        {tabs}
      </div>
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
      <SettingsPage
        actions={ready ? inviteAction : undefined}
        data-testid="org-access"
        description={organizationName
          ? translate("settings.orgAccess.description", {
            organization: organizationName,
          })
          : undefined}
        title={translate("settings.orgAccess.title")}
      >
        {body}
      </SettingsPage>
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
      <ConfirmDialog
        busy={actions.busy}
        cancelAction={
          <Button
            className="pointer-coarse:h-11"
            onClick={() => actions.setConfirm(null)}
            type="button"
            variant="ghost"
          >
            {confirmCopy && "dismiss" in confirmCopy
              ? confirmCopy.dismiss
              : translate("settings.orgAccess.cancel")}
          </Button>
        }
        confirmAction={
          <LoadingButton
            data-testid="org-access-confirm-action"
            loading={actions.busy}
            onClick={() => void actions.runConfirmed()}
            type="button"
            variant="destructive"
          >
            {confirmCopy?.action ?? ""}
          </LoadingButton>
        }
        data-testid="org-access-confirm"
        onOpenChange={(open) => {
          if (!open) actions.setConfirm(null);
        }}
        open={confirm !== null}
        title={confirmCopy?.title ?? ""}
      >
        {confirmCopy?.body}
      </ConfirmDialog>
    </>
  );
}
