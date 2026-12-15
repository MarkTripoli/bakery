import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { OrganizationInvitationConflictReason } from "@bakery/contracts/organization-invitations";
import type { Membership } from "../../api/access-client.ts";
import type { ApiFailure } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  connectedClientsListQueryOptions,
  effectiveAccessQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import { looksLikeEmail } from "../../app/auth-form.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import type { PeopleConfirm } from "./people-confirm.ts";
import {
  type BindingRole,
  MAX_EMAIL_LENGTH,
  type Role,
  type ScopeType,
} from "./people-shared.ts";
import { useAccessActions } from "./use-access-actions.ts";
import type { usePeopleData } from "./use-people-data.ts";

type PeopleData = ReturnType<typeof usePeopleData>;

export type InviteDraft = { email: string; role: Role };
export type BindingDraft = {
  role: BindingRole;
  type: ScopeType;
  scopeId: string;
};

const CLOSED_INVITE: InviteDraft = { email: "", role: "developer" };
const EMPTY_BINDING: BindingDraft = {
  role: "viewer",
  type: "application",
  scopeId: "",
};

export function usePeopleActions(data: PeopleData) {
  const api = useBakeryApi();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const { organizationId, scoped, nameOf } = data;
  const {
    act,
    busy,
    failure,
    intent,
    notice,
    refresh,
    setBusy,
    setNotice,
  } = useAccessActions(scoped);
  const [confirm, setConfirm] = useState<PeopleConfirm | null>(null);
  const [inviting, setInviting] = useState(false);
  const [invite, setInvite] = useState<InviteDraft>(CLOSED_INVITE);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [scopedFor, setScopedFor] = useState<Membership | null>(null);
  const [bindingDraft, setBindingDraft] = useState<BindingDraft>(
    EMPTY_BINDING,
  );
  const [scopedError, setScopedError] = useState<string | null>(null);

  const isStateConflict = (error: ApiFailure) =>
    error.kind === "problem" && failureStatus(error) === 409 &&
    error.problem.code === "STATE_CONFLICT";

  const inviteFailure = (error: ApiFailure, email: string): string => {
    const reason = isStateConflict(error) && error.kind === "problem"
      ? error.problem.reason
      : undefined;
    if (reason === OrganizationInvitationConflictReason.already_invited) {
      return translate("settings.orgAccess.invite.alreadyInvited", { email });
    }
    if (reason === OrganizationInvitationConflictReason.already_member) {
      return translate("settings.orgAccess.invite.alreadyMember", { email });
    }
    return failure(error, "settings.orgAccess.invite.failed");
  };

  const openInvite = () => {
    setNotice(null);
    setInviteError(null);
    setInviting(true);
  };
  const closeInvite = () => {
    if (busy) return;
    setInviting(false);
    setInvite(CLOSED_INVITE);
    setInviteError(null);
  };

  const sendInvitation = async () => {
    if (organizationId === null || busy) return;
    const email = invite.email.trim();
    if (email === "") {
      setInviteError(translate("settings.orgAccess.invite.emailRequired"));
      return;
    }
    if (!looksLikeEmail(email)) {
      setInviteError(translate("settings.orgAccess.invite.emailInvalid"));
      return;
    }
    if (email.length > MAX_EMAIL_LENGTH) {
      setInviteError(translate("settings.orgAccess.invite.emailTooLong"));
      return;
    }
    setInviteError(null);
    setNotice(null);
    setBusy(true);
    try {
      const result = await api.access.invitations.create({
        organizationId,
        input: { email, role: invite.role },
        idempotencyKey: intent.keyFor(`invite:${email}:${invite.role}`),
      });
      if (result.ok) {
        intent.reset();
        setInviting(false);
        setInvite(CLOSED_INVITE);
        setNotice({
          tone: "success",
          text: translate("settings.orgAccess.invite.sent"),
        });
        await refresh("invitations");
      } else {
        setInviteError(inviteFailure(result.error, email));
      }
    } finally {
      setBusy(false);
    }
  };

  const saveRole = async (membership: Membership, role: Role) => {
    if (organizationId === null) return false;
    return await act(
      async () => {
        const result = await api.access.members.update({
          organizationId,
          membershipId: membership.id,
          input: { role },
          version: membership.version,
          idempotencyKey: intent.keyFor(`role:${membership.id}:${role}`),
        });
        if (result.ok && membership.principalId === data.myPrincipalId) {
          await queryClient.invalidateQueries({
            queryKey: effectiveAccessQueryOptions(api, scoped).queryKey,
          });
        }
        return result;
      },
      "settings.orgAccess.member.roleSaved",
      "settings.orgAccess.member.roleFailed",
      ["members"],
      (error) => {
        if (!isStateConflict(error)) return false;
        setNotice({
          tone: "warning",
          text: translate("settings.orgAccess.member.onlyAdmin", {
            name: nameOf(membership.principalId),
          }),
        });
        return true;
      },
    );
  };

  const changeRole = async (membership: Membership, role: Role) => {
    if (role === membership.role || busy) return;
    if (membership.principalId === data.myPrincipalId) {
      setConfirm({ kind: "changeOwnRole", membership, role });
      return;
    }
    await saveRole(membership, role);
  };

  const openScoped = (membership: Membership) => {
    setNotice(null);
    setScopedError(null);
    setBindingDraft(EMPTY_BINDING);
    setScopedFor(membership);
  };

  const addBinding = async () => {
    if (organizationId === null || scopedFor === null) return;
    if (bindingDraft.scopeId === "") {
      setScopedError(translate("settings.orgAccess.binding.scopeRequired"));
      return;
    }
    setScopedError(null);
    const target = scopedFor;
    const ok = await act(
      () =>
        api.access.bindings.create({
          organizationId,
          input: {
            principalId: target.principalId,
            roleKey: bindingDraft.role,
            scopeType: bindingDraft.type,
            scopeId: bindingDraft.scopeId,
          },
          idempotencyKey: intent.keyFor(
            `bind:${target.id}:${bindingDraft.role}:${bindingDraft.scopeId}`,
          ),
        }),
      "settings.orgAccess.binding.added",
      "settings.orgAccess.binding.failed",
      ["bindings"],
    );
    if (ok) setBindingDraft(EMPTY_BINDING);
  };

  const runConfirmed = async () => {
    if (confirm === null || organizationId === null) return;
    const action = confirm;
    switch (action.kind) {
      case "removeMember":
        await act(
          () =>
            api.access.members.remove({
              organizationId,
              membershipId: action.membership.id,
              version: action.membership.version,
              idempotencyKey: intent.keyFor(`remove:${action.membership.id}`),
            }),
          "settings.orgAccess.member.removed",
          "settings.orgAccess.member.removeFailed",
          ["members", "bindings", "principals"],
        );
        break;
      case "cancelInvitation":
        await act(
          () =>
            api.access.invitations.cancel({
              organizationId,
              invitationId: action.invitation.id,
              idempotencyKey: intent.keyFor(
                `cancel:${action.invitation.id}`,
              ),
            }),
          "settings.orgAccess.invitation.canceled",
          "settings.orgAccess.invitation.cancelFailed",
          ["invitations"],
        );
        break;
      case "removeBinding":
        await act(
          () =>
            api.access.bindings.delete({
              organizationId,
              bindingId: action.binding.id,
              version: action.binding.version,
              idempotencyKey: intent.keyFor(`unbind:${action.binding.id}`),
            }),
          "settings.orgAccess.binding.removed",
          "settings.orgAccess.binding.removeFailed",
          ["bindings"],
        );
        break;
      case "revokeClient":
        await act(
          async () => {
            const result = await api.connectedClients.revoke(action.id);
            await queryClient.invalidateQueries({
              queryKey: connectedClientsListQueryOptions(api, scoped)
                .queryKey,
            });
            return result;
          },
          "settings.orgAccess.client.revoked",
          "settings.orgAccess.client.revokeFailed",
          [],
        );
        break;
      case "changeOwnRole":
        await saveRole(action.membership, action.role);
        break;
    }
    setConfirm(null);
  };

  return {
    addBinding,
    bindingDraft,
    busy,
    changeRole,
    closeInvite,
    confirm,
    invite,
    inviteError,
    inviting,
    notice,
    openInvite,
    openScoped,
    runConfirmed,
    scopedError,
    scopedFor,
    sendInvitation,
    setBindingDraft,
    setConfirm,
    setInvite,
    setNotice,
    setScopedFor,
  };
}
