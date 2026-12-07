import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { OrganizationInvitationConflictReason } from "@bakery/contracts/organization-invitations";
import type { MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import type {
  AccessBindingRecord,
  AccessTokenCreated,
  AccessTokenRecord,
  Invitation,
  Membership,
  PrincipalRecord,
} from "../api/access-client.ts";
import type { ApiFailure, ApiResult } from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  connectedClientsListQueryOptions,
  effectiveAccessQueryOptions,
  organizationQueryOptions,
} from "../api/query.ts";
import { asyncKindForError, failureStatus } from "../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { focusAfterPaint } from "../app/focus.ts";
import * as organizationSelection from "../app/organization-selection.ts";
import { protectedQueryKey } from "../app/query-scope.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { useSession } from "../app/session-context.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../shell/offline-read.tsx";

const PAGE_LIMIT = 100;
const MAX_EMAIL_LENGTH = 254;
const ROLES = ["admin", "developer", "viewer", "guest"] as const;
type Role = (typeof ROLES)[number];
const BINDING_ROLES = ["viewer", "developer"] as const;
type BindingRole = (typeof BINDING_ROLES)[number];
const SCOPE_TYPES = ["application", "repository"] as const;
type ScopeType = (typeof SCOPE_TYPES)[number];
const TOKEN_SCOPES = ["bakery:read", "bakery:operate", "bakery:admin"] as const;
const TOKEN_DAYS = [30, 90, 365] as const;

const ROLE_KEYS: Readonly<Record<Role, MessageKey>> = {
  admin: "access.role.admin",
  developer: "access.role.developer",
  viewer: "access.role.viewer",
  guest: "access.role.guest",
};
const SCOPE_TYPE_KEYS: Readonly<Record<ScopeType, MessageKey>> = {
  application: "settings.orgAccess.scope.application",
  repository: "settings.orgAccess.scope.repository",
};
const TOKEN_SCOPE_KEYS: Readonly<Record<string, MessageKey>> = {
  "bakery:read": "settings.orgAccess.tokenScope.read",
  "bakery:operate": "settings.orgAccess.tokenScope.operate",
  "bakery:admin": "settings.orgAccess.tokenScope.admin",
};

type Confirm =
  | { kind: "removeMember"; membership: Membership; name: string }
  | { kind: "cancelInvitation"; invitation: Invitation }
  | { kind: "revokeToken"; token: AccessTokenRecord; owner?: string }
  | { kind: "removeBinding"; binding: AccessBindingRecord; name: string }
  | { kind: "revokeClient"; id: string; name: string };

/** A mutation attempt kept so a retry after a transport failure replays it. */
function useIntent() {
  const intent = useRef<{ signature: string; key: string } | null>(null);
  return (signature: string) => {
    if (intent.current?.signature !== signature) {
      intent.current = { signature, key: crypto.randomUUID() };
    }
    return intent.current.key;
  };
}

function shortId(id: string) {
  return id.slice(0, 8);
}

const SELF_TOKEN_OWNER = "self";

type TokenDraft = {
  open: boolean;
  principalId: string;
  name: string;
  scope: string;
  days: number;
};

const CLOSED_TOKEN_DRAFT: TokenDraft = {
  open: false,
  principalId: "",
  name: "",
  scope: "bakery:read",
  days: 30,
};

/**
 * `/settings/organization/access`. Who can do what in this organization:
 * members and their roles by scope, invitations, service accounts and their
 * tokens, and the caller's connected clients. Everything is a live read of the
 * server's answer and every change is a session-only mutation the server
 * audits; this page never decides who is allowed, it shows the server's
 * answer. A person without the Admin role gets a notice and no data.
 */
export function OrganizationAccessPage({
  page = "members",
  tab = "members",
}: {
  /** Which subject this route holds: the Members page or Service accounts. */
  readonly page?: "members" | "service-accounts";
  readonly tab?: "members" | "invitations";
}) {
  const api = useBakeryApi();
  const navigate = useNavigate();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const scoped = { ...scope, organizationId };
  const intentKey = useIntent();

  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scoped),
    retry: false,
  });
  const refuses = useAccessRefusal();
  const organization = useQuery(organizationQueryOptions(api, scoped));
  const isAdmin = access.data?.role === "admin";
  const myPrincipalId = useSession().identity?.principalId ?? null;
  const personalTitleKey = isAdmin
    ? "settings.orgAccess.personal.titleAdmin"
    : "settings.orgAccess.personal.title";
  // Any member reads the service accounts and tokens page; the Members page
  // stays Admin-only (issue 233, owner-directed split).
  const member = access.data !== undefined;
  const enabled = organizationId !== null && member;
  // Members feed the role shown beside a service account, so the
  // service-accounts page reads them too; the Members page itself stays
  // Admin-only.
  const membersEnabled = enabled && (isAdmin || page === "service-accounts");
  const read = <T,>(
    name: string,
    load: (id: string, signal: AbortSignal) => Promise<ApiResult<T>>,
  ) => ({
    queryKey: protectedQueryKey(scoped, `access.${name}`, {}),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const result = await load(organizationId ?? "", signal);
      if (!result.ok) throw result.error;
      return result.data;
    },
    enabled,
    retry: false,
  });
  const members = useQuery({
    ...read("members", (id, signal) =>
      api.access.members.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
    enabled: membersEnabled,
  });
  const invitations = useQuery({
    ...read("invitations", (id, signal) =>
      api.access.invitations.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
    enabled: membersEnabled,
  });
  const principals = useQuery({
    ...read("principals", (id, signal) =>
      api.access.principals.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
    enabled,
  });
  const tokens = useQuery({
    ...read("tokens", (id, signal) =>
      api.access.tokens.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
    enabled,
  });
  const bindings = useQuery({
    ...read("bindings", (id, signal) =>
      api.access.bindings.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
    enabled: membersEnabled,
  });
  const applications = useQuery({
    ...read(
      "applications",
      (id, signal) =>
        api.listApplications({ organizationId: id, limit: PAGE_LIMIT, signal }),
    ),
    enabled: membersEnabled,
  });
  const repositories = useQuery({
    ...read(
      "repositories",
      (id, signal) =>
        api.listRepositories({ organizationId: id, limit: PAGE_LIMIT, signal }),
    ),
    enabled: membersEnabled,
  });
  const clients = useQuery({
    ...connectedClientsListQueryOptions(api, scoped),
    enabled,
    retry: false,
  });

  const [invite, setInvite] = useState<
    { email: string; role: Role; open: boolean }
  >({ email: "", role: "developer", open: false });
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  useEffect(() => {
    if (invite.open) {
      document.getElementById("org-access-invite-email")?.focus();
    }
  }, [invite.open]);
  const [notice, setNotice] = useState<
    { tone: "success" | "error"; text: string } | null
  >(null);
  const [created, setCreated] = useState<AccessTokenCreated | null>(null);
  const [editing, setEditing] = useState<Membership | null>(null);
  const [roleDraft, setRoleDraft] = useState<Role>("developer");
  const [bindingDraft, setBindingDraft] = useState<
    { role: BindingRole; type: ScopeType; scopeId: string }
  >({ role: "viewer", type: "application", scopeId: "" });
  const [accountDraft, setAccountDraft] = useState<
    { open: boolean; name: string; role: Role | "none" }
  >({ open: false, name: "", role: "developer" });
  const [tokenDraft, setTokenDraft] = useState<TokenDraft>(CLOSED_TOKEN_DRAFT);
  const tokenFormRef = useRef<HTMLFormElement>(null);
  const tokenOpener = useRef<HTMLElement | null>(null);
  const tokenFormOpen = tokenDraft.open;
  useEffect(() => {
    if (!tokenFormOpen) return;
    focusAfterPaint(() =>
      tokenFormRef.current?.querySelector<HTMLElement>("input, select")
    );
  }, [tokenFormOpen]);
  const cancelTokenForm = () => {
    setTokenDraft(CLOSED_TOKEN_DRAFT);
    focusAfterPaint(() => tokenOpener.current);
  };
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [busy, setBusy] = useState(false);

  // The English catalog is British, so its dates read day first.
  const dateLocale = locale === "en" ? "en-GB" : locale;
  const when = new Intl.DateTimeFormat(dateLocale, {
    dateStyle: "medium",
    timeZone,
  });
  const whenShort = new Intl.DateTimeFormat(dateLocale, {
    day: "numeric",
    month: "short",
    timeZone,
  });
  const people = useMemo(() => {
    const byId = new Map<string, PrincipalRecord>();
    for (const principal of principals.data?.items ?? []) {
      byId.set(principal.id, principal);
    }
    return byId;
  }, [principals.data]);
  const nameOf = (principalId: string) =>
    people.get(principalId)?.displayName ?? shortId(principalId);
  const resourceName = (type: string, id: string) => {
    if (type === "application") {
      return applications.data?.items.find((item) => item.id === id)?.name ??
        shortId(id);
    }
    const repository = repositories.data?.items.find((item) => item.id === id);
    return repository ? `${repository.owner}/${repository.name}` : shortId(id);
  };

  const refresh = async (...names: string[]) => {
    await Promise.all(
      names.map((name) =>
        queryClient.invalidateQueries({
          queryKey: protectedQueryKey(scoped, `access.${name}`, {}),
        })
      ),
    );
  };
  const failure = (error: ApiFailure, fallback: MessageKey): string => {
    const status = failureStatus(error);
    const code = error.kind === "problem" ? error.problem.code : null;
    if (code === "SESSION_REQUIRED") {
      return translate("settings.orgAccess.error.sessionRequired");
    }
    if (status === 409 && code === "STATE_CONFLICT") {
      return translate("settings.orgAccess.error.conflict");
    }
    if (status === 409 || status === 412) {
      return translate("settings.orgAccess.error.stale");
    }
    if (asyncKindForError(error) === "forbidden") {
      return translate("settings.orgAccess.error.forbidden");
    }
    return translate(fallback);
  };
  const act = async (
    work: () => Promise<ApiResult<unknown>>,
    done: MessageKey,
    fallback: MessageKey,
    names: string[],
    handled?: (error: ApiFailure) => boolean,
  ): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      const result = await work();
      if (result.ok) {
        setNotice({ tone: "success", text: translate(done) });
        await refresh(...names);
        return true;
      }
      if (handled?.(result.error) !== true) {
        setNotice({ tone: "error", text: failure(result.error, fallback) });
      }
      await refresh(...names);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const inviteFailure = (error: ApiFailure, email: string): string => {
    const reason = error.kind === "problem" &&
        failureStatus(error) === 409 && error.problem.code === "STATE_CONFLICT"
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

  const sendInvitation = async () => {
    if (organizationId === null || busy) return;
    const email = invite.email.trim();
    if (email === "") {
      setInviteError(translate("settings.orgAccess.invite.emailRequired"));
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
        idempotencyKey: intentKey(`invite:${email}:${invite.role}`),
      });
      if (result.ok) {
        setInvite({ email: "", role: "developer", open: false });
        setNotice({
          tone: "success",
          text: translate("settings.orgAccess.invite.sent"),
        });
        await refresh("invitations");
      } else {
        setInviteError(inviteFailure(result.error, email));
        document.getElementById("org-access-invite-email")?.focus();
      }
    } finally {
      setBusy(false);
    }
  };

  const saveRole = async () => {
    if (organizationId === null || editing === null) return;
    const target = editing;
    setRoleError(null);
    if (
      await act(
        () =>
          api.access.members.update({
            organizationId,
            membershipId: target.id,
            input: { role: roleDraft },
            version: target.version,
            idempotencyKey: intentKey(`role:${target.id}:${roleDraft}`),
          }),
        "settings.orgAccess.member.roleSaved",
        "settings.orgAccess.member.roleFailed",
        ["members"],
        (error) => {
          if (
            error.kind !== "problem" || failureStatus(error) !== 409 ||
            error.problem.code !== "STATE_CONFLICT"
          ) return false;
          setRoleError(
            translate("settings.orgAccess.member.onlyAdmin", {
              name: nameOf(target.principalId),
            }),
          );
          return true;
        },
      )
    ) setEditing(null);
  };
  const addBinding = async () => {
    if (organizationId === null || editing === null) return;
    if (bindingDraft.scopeId === "") {
      setNotice({
        tone: "error",
        text: translate("settings.orgAccess.binding.scopeRequired"),
      });
      return;
    }
    const target = editing;
    await act(
      () =>
        api.access.bindings.create({
          organizationId,
          input: {
            principalId: target.principalId,
            roleKey: bindingDraft.role,
            scopeType: bindingDraft.type,
            scopeId: bindingDraft.scopeId,
          },
          idempotencyKey: intentKey(
            `bind:${target.id}:${bindingDraft.role}:${bindingDraft.scopeId}`,
          ),
        }),
      "settings.orgAccess.binding.added",
      "settings.orgAccess.binding.failed",
      ["bindings"],
    );
  };
  const createAccount = async () => {
    if (organizationId === null) return;
    const name = accountDraft.name.trim();
    if (name === "") {
      setNotice({
        tone: "error",
        text: translate("settings.orgAccess.account.nameRequired"),
      });
      return;
    }
    const ok = await act(
      () =>
        api.access.principals.create({
          organizationId,
          input: {
            displayName: name,
            role: accountDraft.role === "none" ? null : accountDraft.role,
          },
          idempotencyKey: intentKey(
            `account:${name}:${accountDraft.role}`,
          ),
        }),
      "settings.orgAccess.account.created",
      "settings.orgAccess.account.failed",
      ["principals", "members"],
    );
    if (ok) setAccountDraft({ open: false, name: "", role: "developer" });
  };
  const createToken = async () => {
    if (organizationId === null) return;
    const name = tokenDraft.name.trim();
    const ownerKnown = tokenDraft.principalId === SELF_TOKEN_OWNER ||
      serviceAccounts.some((account) => account.id === tokenDraft.principalId);
    if (name === "" || !ownerKnown) {
      setNotice({
        tone: "error",
        text: translate("settings.orgAccess.token.fieldsRequired"),
      });
      return;
    }
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.access.tokens.create({
        organizationId,
        input: {
          ...(tokenDraft.principalId === SELF_TOKEN_OWNER
            ? {}
            : { principalId: tokenDraft.principalId }),
          name,
          scopes: [tokenDraft.scope],
          expiresAt: new Date(Date.now() + tokenDraft.days * 86_400_000)
            .toISOString(),
        },
        idempotencyKey: intentKey(
          `token:${tokenDraft.principalId}:${name}:${tokenDraft.scope}:${tokenDraft.days}`,
        ),
      });
      if (result.ok) {
        setCreated(result.data);
        setTokenDraft(CLOSED_TOKEN_DRAFT);
        await refresh("tokens");
      } else {
        setNotice({
          tone: "error",
          text: failure(result.error, "settings.orgAccess.token.failed"),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const runConfirmed = async () => {
    if (confirm === null || organizationId === null) return;
    const action = confirm;
    const ok = await (async () => {
      switch (action.kind) {
        case "removeMember":
          return await act(
            () =>
              api.access.members.remove({
                organizationId,
                membershipId: action.membership.id,
                version: action.membership.version,
                idempotencyKey: intentKey(`remove:${action.membership.id}`),
              }),
            "settings.orgAccess.member.removed",
            "settings.orgAccess.member.removeFailed",
            ["members", "bindings", "principals"],
          );
        case "cancelInvitation":
          return await act(
            () =>
              api.access.invitations.cancel({
                organizationId,
                invitationId: action.invitation.id,
                idempotencyKey: intentKey(`cancel:${action.invitation.id}`),
              }),
            "settings.orgAccess.invitation.canceled",
            "settings.orgAccess.invitation.cancelFailed",
            ["invitations"],
          );
        case "revokeToken":
          return await act(
            () =>
              api.access.tokens.revoke({
                organizationId,
                tokenId: action.token.id,
                version: action.token.version,
                idempotencyKey: intentKey(`revoke:${action.token.id}`),
              }),
            "settings.orgAccess.token.revoked",
            "settings.orgAccess.token.revokeFailed",
            ["tokens"],
          );
        case "removeBinding":
          return await act(
            () =>
              api.access.bindings.delete({
                organizationId,
                bindingId: action.binding.id,
                version: action.binding.version,
                idempotencyKey: intentKey(`unbind:${action.binding.id}`),
              }),
            "settings.orgAccess.binding.removed",
            "settings.orgAccess.binding.removeFailed",
            ["bindings"],
          );
        case "revokeClient":
          return await act(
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
      }
    })();
    if (ok) {
      setConfirm(null);
      if (action.kind === "removeMember") setEditing(null);
    } else setConfirm(null);
  };

  // --- derived view -------------------------------------------------------
  const loadFailures = [
    members,
    invitations,
    principals,
    tokens,
    bindings,
    applications,
    repositories,
  ].filter((query) => query.isError);

  const loading = organizationId === null ? restoring : access.isPending;
  const refused = !loading &&
    [access, members].some((query) => query.isError && refuses(query.error));
  const offline = useOffline();
  const waitingOffline = loading && offline;
  const forbidden = !loading && organizationId !== null &&
    (access.isError ||
      (access.data !== undefined && !isAdmin && page === "members"));
  const pendingInvitations = (invitations.data?.items ?? []).filter((item) =>
    item.status === "pending"
  );
  const memberItems = members.data?.items ?? [];
  const humans = memberItems.filter((item) =>
    people.get(item.principalId)?.principalType !== "service"
  );
  const serviceAccounts = (principals.data?.items ?? []).filter((item) =>
    item.principalType === "service"
  );
  const liveTokens = (tokens.data?.items ?? []).filter((item) =>
    item.revokedAt === null
  );
  const myClients = (clients.data?.items ?? []).filter((item) =>
    item.organizationId === organizationId
  );
  const bindingsOf = (principalId: string) =>
    (bindings.data?.items ?? []).filter((item) =>
      item.principalId === principalId
    );
  const roleLabel = (role: string | null) =>
    role === null
      ? translate("settings.orgAccess.role.none")
      : ROLE_KEYS[role as Role]
      ? translate(ROLE_KEYS[role as Role])
      : role;
  const organizationName = organization.data?.name ?? "";

  const reloadAll = () => {
    void access.refetch();
    for (
      const query of [
        members,
        invitations,
        principals,
        tokens,
        bindings,
        applications,
        repositories,
      ]
    ) void query.refetch();
  };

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
            {
              email: confirm.invitation.email,
            },
          ),
          body: translate("settings.orgAccess.confirm.cancelInvitation.body"),
          dismiss: translate("settings.orgAccess.invitation.keep"),
          action: translate("settings.orgAccess.invitation.cancelLong"),
        };
      case "revokeToken":
        return {
          title: confirm.owner === undefined
            ? translate("settings.orgAccess.confirm.revokeToken.title", {
              name: confirm.token.name,
            })
            : translate(
              "settings.orgAccess.confirm.revokePersonalToken.title",
              { name: confirm.owner, token: confirm.token.name },
            ),
          body: confirm.owner === undefined
            ? translate("settings.orgAccess.confirm.revokeToken.body")
            : translate("settings.orgAccess.confirm.revokePersonalToken.body"),
          dismiss: translate("settings.orgAccess.cancel"),
          action: translate("settings.orgAccess.token.revokeLong"),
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
    }
  })();

  const resourceOptions = (type: ScopeType) =>
    (type === "application"
      ? applications.data?.items ?? []
      : repositories.data?.items ?? []).map((item) => ({
        value: item.id,
        label: item.name,
      }));

  const editBindings = editing === null ? [] : bindingsOf(editing.principalId);

  const showSections = !loading && !forbidden && !refused &&
    loadFailures.length === 0 &&
    (isAdmin || page === "service-accounts");
  const anyUnread = (...reads: readonly { readonly isPending: boolean }[]) =>
    showSections && enabled && reads.some((query) => query.isPending);
  const regionsLoading: Readonly<Record<string, boolean>> = {
    "org-access-members": anyUnread(members, bindings, principals),
    "org-access-invitations": anyUnread(invitations),
    "org-access-personal-tokens": anyUnread(tokens, principals),
    "org-access-accounts": anyUnread(principals, tokens, members),
    "org-access-clients": anyUnread(clients),
  };
  const withRegionLoading = (
    section: UI.AccessSettingsSection,
  ): UI.AccessSettingsSection =>
    regionsLoading[section.id]
      ? {
        id: section.id,
        testId: section.testId,
        title: section.title,
        titleHelp: section.titleHelp,
        titleHelpPhoneOnly: section.titleHelpPhoneOnly,
        children: (
          <LoadingArea>
            <UI.Stack
              aria-busy="true"
              aria-label={translate("settings.orgAccess.regionLoading")}
              data-testid={`${section.id}-loading`}
              gap="compact"
              role="status"
            >
              <UI.Skeleton shape="row" />
              <UI.Skeleton shape="row" />
            </UI.Stack>
          </LoadingArea>
        ),
      }
      : section;
  const pageState = waitingOffline
    ? "default"
    : loading
    ? "loading"
    : forbidden || refused
    ? "default"
    : loadFailures.length > 0
    ? "error"
    : "default";
  // A token's stored prefix is "bk_…9d2f"; only the last four characters are
  // worth reading (issue 233, fix 7).
  const tokenEnding = (prefix: string) => prefix.slice(-4);
  const scopeText = (type: string, role: string) =>
    `${translate(SCOPE_TYPE_KEYS[type as ScopeType])} · ${roleLabel(role)}`;
  const organizationText = (role: string | null, inactive: boolean) =>
    `${translate("settings.orgAccess.scope.organization")} · ${
      roleLabel(role)
    }${
      inactive ? ` · ${translate("settings.orgAccess.member.inactive")}` : ""
    }`;
  /**
   * A person with no organization-wide role (a guest) is shown by what a scope
   * grants them: their first scoped role is the row, the rest follow it.
   */
  const memberRows: UI.AccessSettingsRow[] = humans.flatMap((membership) => {
    const name = nameOf(membership.principalId);
    const own = bindingsOf(membership.principalId);
    // A guest with scoped roles has no organization role worth showing, so the
    // scopes lead; everyone else shows their organization role first and then
    // whatever their scopes add. Either way it is one row per person (fix 2).
    const scopedOnly = membership.role === "guest" && own.length > 0;
    const scoped = own;
    const rows: UI.AccessSettingsRow[] = [{
      id: membership.id,
      testId: `org-access-member-${membership.id}`,

      identity: name,
      emphasis: true,
      // One person, one row: further scoped roles stack inside the same row
      // rather than appearing under a nameless duplicate (#233 fix 2).
      cells: [
        <UI.Stack gap="compact" key="role">
          {scopedOnly ? null : (
            <UI.Text>
              {organizationText(
                membership.role,
                membership.status === "inactive",
              )}
            </UI.Text>
          )}
          {scoped.map((binding) => (
            <UI.Text key={binding.id}>
              {scopeText(binding.scopeType, binding.roleKey)}
            </UI.Text>
          ))}
        </UI.Stack>,
        <UI.Stack gap="compact" key="resource">
          {scopedOnly ? null : (
            <UI.Text>
              {membership.role === "guest"
                ? translate("settings.orgAccess.scope.guestOnly")
                : translate("settings.orgAccess.scope.all")}
            </UI.Text>
          )}
          {scoped.map((binding) => (
            <UI.Text key={binding.id}>
              {resourceName(binding.scopeType, binding.scopeId)}
            </UI.Text>
          ))}
        </UI.Stack>,
      ],
      // A phone reads each role with the scope it applies to, one line each
      // (issue 233, fix 1/5).
      phoneCells: [
        ...(scopedOnly ? [] : [
          `${
            organizationText(
              membership.role,
              membership.status === "inactive",
            )
          } · ${
            membership.role === "guest"
              ? translate("settings.orgAccess.scope.guestOnly")
              : translate("settings.orgAccess.scope.all")
          }`,
        ]),
        ...scoped.map((binding) =>
          `${scopeText(binding.scopeType, binding.roleKey)} · ${
            resourceName(binding.scopeType, binding.scopeId)
          }`
        ),
      ],
      action: (
        <UI.Button
          aria-label={translate("settings.orgAccess.member.editNamed", {
            name,
          })}
          data-testid={`org-access-edit-${membership.id}`}
          onClick={() => {
            setNotice(null);
            setRoleError(null);
            setEditing(membership);
            setRoleDraft(membership.role as Role);
            setBindingDraft({
              role: "viewer",
              type: "application",
              scopeId: "",
            });
          }}
          type="button"
          variant="secondary"
        >
          {translate("settings.orgAccess.member.edit")}
        </UI.Button>
      ),
    }];
    return rows;
  });
  const invitationRows: UI.AccessSettingsRow[] = pendingInvitations.map((
    invitation,
  ) => ({
    id: invitation.id,
    testId: `org-access-invitation-${invitation.id}`,
    identity: invitation.email,
    cells: [
      `${translate("settings.orgAccess.scope.organization")} · ${
        roleLabel(invitation.role)
      }`,
      whenShort.format(new Date(invitation.expiresAt)),
    ],
    phoneCells: [
      `${translate("settings.orgAccess.scope.organization")} · ${
        roleLabel(invitation.role)
      }`,
      translate("settings.orgAccess.invitation.expires", {
        date: whenShort.format(new Date(invitation.expiresAt)),
      }),
    ],
    actionTone: "destructive",
    action: (
      <>
        <UI.Button
          aria-describedby={`org-access-cancel-for-${invitation.id}`}
          data-testid={`org-access-cancel-${invitation.id}`}
          onClick={() => setConfirm({ kind: "cancelInvitation", invitation })}
          type="button"
          variant="secondary"
        >
          {translate("settings.orgAccess.invitation.cancelLong")}
        </UI.Button>
        <UI.VisuallyHidden id={`org-access-cancel-for-${invitation.id}`}>
          {invitation.email}
        </UI.VisuallyHidden>
      </>
    ),
  }));
  const personalOwnerName = (principalId: string) =>
    people.get(principalId)?.displayName ??
      memberItems.find((item) => item.principalId === principalId)
        ?.displayName ??
      shortId(principalId);
  const serviceIds = new Set(serviceAccounts.map((account) => account.id));
  const personalTokenRows: UI.AccessSettingsRow[] = liveTokens
    .filter((token) => !serviceIds.has(token.principalId))
    .map((token) => {
      const mine = token.principalId === myPrincipalId;
      const owner = mine
        ? translate("settings.orgAccess.personal.ownerYou")
        : personalOwnerName(token.principalId);
      const ending = translate("settings.orgAccess.token.ending", {
        ending: tokenEnding(token.prefix),
      });
      return {
        id: token.id,
        testId: `org-access-personal-token-${token.id}`,
        identity: `${token.name} · ${ending}`,
        cells: [
          ...(isAdmin ? [owner] : []),
          when.format(new Date(token.expiresAt)),
        ],
        phoneCells: [
          ...(isAdmin ? [owner] : []),
          translate("settings.orgAccess.token.expiresOn", {
            date: when.format(new Date(token.expiresAt)),
          }),
        ],
        actionTone: "destructive",
        action: (
          <UI.Button
            aria-label={`${
              translate("settings.orgAccess.token.revoke")
            } ${token.name}`}
            data-testid={`org-access-revoke-personal-${token.id}`}
            onClick={() =>
              setConfirm(
                mine
                  ? { kind: "revokeToken", token }
                  : { kind: "revokeToken", token, owner },
              )}
            type="button"
            variant="secondary"
          >
            {translate("settings.orgAccess.token.revoke")}
          </UI.Button>
        ),
      };
    });
  const accountRows: UI.AccessSettingsRow[] = serviceAccounts.flatMap(
    (account) => {
      const membership = memberItems.find((item) =>
        item.principalId === account.id
      );
      const mine = liveTokens.filter((token) =>
        token.principalId === account.id
      );
      const own = bindingsOf(account.id);
      const role = membership?.role ?? null;
      const scopedOnly = (role === null || role === "guest") &&
        own.length > 0;
      const inactive = account.disabledAt !== null;
      const grant = scopedOnly
        ? scopeText(own[0].scopeType, own[0].roleKey)
        : organizationText(role, inactive);
      const resources = (scopedOnly ? own : []).map((binding) =>
        resourceName(binding.scopeType, binding.scopeId)
      ).join(", ");
      const grantCell = (
        <span title={resources || undefined}>
          {grant}
          {resources
            ? <UI.VisuallyHidden>{` · ${resources}`}</UI.VisuallyHidden>
            : null}
        </span>
      );
      const named = (
        <span data-testid={`org-access-account-${account.id}`}>
          {account.displayName}
        </span>
      );
      // An Admin sees who made each service account; a member sees only
      // their own, so the column would always repeat their name.
      const createdBy = isAdmin
        ? people.get(account.createdByPrincipalId ?? "")?.displayName ??
          translate("settings.orgAccess.account.createdByUnknown")
        : null;
      if (mine.length === 0) {
        const none = translate("settings.orgAccess.token.none");
        return [{
          id: account.id,
          identity: isAdmin ? <>{named}{` · ${none}`}</> : named,
          emphasis: true,
          cells: [
            grantCell,
            ...(isAdmin ? [createdBy ?? ""] : [none]),
          ],
        }];
      }
      return mine.map((token, index) => {
        const tokenFacts = `${
          token.scopes.map((scopeName) =>
            TOKEN_SCOPE_KEYS[scopeName]
              ? translate(TOKEN_SCOPE_KEYS[scopeName])
              : scopeName
          ).join(", ")
        } · ${
          translate("settings.orgAccess.token.expiresOn", {
            date: when.format(new Date(token.expiresAt)),
          })
        }`;
        const ending = (
          <span key="prefix" title={tokenFacts}>
            {translate("settings.orgAccess.token.endingShort", {
              ending: tokenEnding(token.prefix),
            })}
            <UI.VisuallyHidden>{` · ${tokenFacts}`}</UI.VisuallyHidden>
          </span>
        );
        const accountName = index === 0
          ? named
          : <UI.VisuallyHidden>{account.displayName}</UI.VisuallyHidden>;
        return {
          id: token.id,
          testId: `org-access-token-${token.id}`,
          identity: isAdmin ? <>{accountName}{" · "}{ending}</> : accountName,
          emphasis: true,
          cells: [
            index === 0 ? grantCell : "",
            ...(isAdmin ? [index === 0 ? createdBy ?? "" : ""] : [ending]),
          ],
          phoneCells: isAdmin ? [grant] : [
            grant,
            translate("settings.orgAccess.token.ending", {
              ending: tokenEnding(token.prefix),
            }),
          ],
          actionTone: "destructive",
          action: (
            <UI.Button
              aria-label={`${
                translate("settings.orgAccess.token.revoke")
              } ${token.name}`}
              data-testid={`org-access-revoke-${token.id}`}
              onClick={() => setConfirm({ kind: "revokeToken", token })}
              type="button"
              variant="secondary"
            >
              {translate("settings.orgAccess.token.revoke")}
            </UI.Button>
          ),
        };
      });
    },
  );
  const clientRows: UI.AccessSettingsRow[] = myClients.map((client) => ({
    id: client.id,
    testId: `org-access-client-${client.id}`,
    identity: client.clientName,
    cells: [when.format(new Date(client.authorizedAt))],
    phoneCells: [
      translate("settings.orgAccess.clients.authorized", {
        date: when.format(new Date(client.authorizedAt)),
      }),
    ],
    actionTone: "destructive",
    action: (
      <UI.Button
        aria-label={`${
          translate("settings.orgAccess.client.revoke")
        } ${client.clientName}`}
        onClick={() =>
          setConfirm({
            kind: "revokeClient",
            id: client.id,
            name: client.clientName,
          })}
        type="button"
        variant="secondary"
      >
        {translate("settings.orgAccess.client.revoke")}
      </UI.Button>
    ),
  }));

  const accountForm = accountDraft.open
    ? (
      <form
        aria-label={translate("settings.orgAccess.account.new")}
        data-testid="org-access-account-form"
        onSubmit={(event) => {
          event.preventDefault();
          void createAccount();
        }}
      >
        <UI.Field
          htmlFor="org-access-account-name"
          label={translate("settings.orgAccess.account.name")}
        >
          <UI.TextInput
            autoComplete="off"
            id="org-access-account-name"
            name="name"
            onChange={(name) =>
              setAccountDraft((value) => ({ ...value, name }))}
            type="text"
            value={accountDraft.name}
          />
        </UI.Field>
        <UI.Combobox
          label={translate("settings.orgAccess.account.role")}
          onChange={(event) =>
            setAccountDraft((value) => ({
              ...value,
              role: event.target.value as Role | "none",
            }))}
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
          value={accountDraft.role}
        />
        <UI.Button loading={busy} type="submit">
          {translate("settings.orgAccess.account.create")}
        </UI.Button>
      </form>
    )
    : null;
  const personalDraft = tokenDraft.principalId === SELF_TOKEN_OWNER;
  const createdCallout = created === null ? undefined : {
    testId: "org-access-new-token",
    text: translate("settings.orgAccess.token.shownOnce"),
    textShort: translate("settings.orgAccess.token.shownOnceShort"),
    value: (
      <span data-testid="org-access-token-secret">
        {created.secret}
      </span>
    ),
    onDismiss: () => setCreated(null),
    dismissLabel: translate("settings.orgAccess.dismiss"),
  };
  const tokenForm = tokenDraft.open
    ? (
      <form
        aria-label={translate("settings.orgAccess.token.new")}
        data-testid="org-access-token-form"
        ref={tokenFormRef}
        onSubmit={(event) => {
          event.preventDefault();
          void createToken();
        }}
      >
        <UI.Stack gap="standard">
          {tokenDraft.principalId === SELF_TOKEN_OWNER ? null : (
            <UI.Combobox
              label={translate("settings.orgAccess.token.account")}
              onChange={(event) =>
                setTokenDraft((value) => ({
                  ...value,
                  principalId: event.target.value,
                }))}
              options={serviceAccounts.map((item) => ({
                value: item.id,
                label: item.displayName,
              }))}
              value={tokenDraft.principalId}
            />
          )}
          <UI.Field
            htmlFor="org-access-token-name"
            label={translate("settings.orgAccess.token.name")}
          >
            <UI.TextInput
              autoComplete="off"
              id="org-access-token-name"
              name="tokenName"
              onChange={(name) =>
                setTokenDraft((value) => ({ ...value, name }))}
              type="text"
              value={tokenDraft.name}
            />
          </UI.Field>
          <UI.Combobox
            label={translate("settings.orgAccess.token.scope")}
            onChange={(event) =>
              setTokenDraft((value) => ({
                ...value,
                scope: event.target.value,
              }))}
            options={TOKEN_SCOPES.map((value) => ({
              value,
              label: translate(TOKEN_SCOPE_KEYS[value]),
            }))}
            value={tokenDraft.scope}
          />
          <UI.Combobox
            label={translate("settings.orgAccess.token.expires")}
            onChange={(event) =>
              setTokenDraft((value) => ({
                ...value,
                days: Number(event.target.value),
              }))}
            options={TOKEN_DAYS.map((days) => ({
              value: String(days),
              label: translate("settings.orgAccess.token.days", { days }),
            }))}
            value={String(tokenDraft.days)}
          />
          <UI.Inline gap="compact">
            <UI.Button
              data-testid="org-access-token-create"
              loading={busy}
              type="submit"
            >
              {translate("settings.orgAccess.token.create")}
            </UI.Button>
            <UI.Button
              data-testid="org-access-token-cancel"
              onClick={cancelTokenForm}
              type="button"
              variant="secondary"
            >
              {translate("settings.orgAccess.cancel")}
            </UI.Button>
          </UI.Inline>
        </UI.Stack>
      </form>
    )
    : null;
  const inviteForm = invite.open
    ? (
      <form
        aria-label={translate("settings.orgAccess.invite.title")}
        data-testid="org-access-invite-form"
        onSubmit={(event) => {
          event.preventDefault();
          void sendInvitation();
        }}
      >
        <UI.Stack gap="spacious">
          <UI.Stack gap="standard">
            <UI.Heading level="section">
              {translate("settings.orgAccess.invite.title")}
            </UI.Heading>
            <UI.Field
              htmlFor="org-access-invite-email"
              label={translate("settings.orgAccess.invite.email")}
              error={inviteError ?? undefined}
              state={inviteError ? "invalid" : "default"}
            >
              <UI.TextInput
                autoComplete="off"
                id="org-access-invite-email"
                invalid={inviteError !== null}
                name="email"
                onChange={(email) =>
                  setInvite((value) => ({ ...value, email }))}
                type="email"
                value={invite.email}
              />
            </UI.Field>
            <UI.Combobox
              label={translate("settings.orgAccess.invite.role")}
              onChange={(event) =>
                setInvite((value) => ({
                  ...value,
                  role: event.target.value as Role,
                }))}
              options={ROLES.map((role) => ({
                value: role,
                label: translate(ROLE_KEYS[role]),
              }))}
              value={invite.role}
            />
          </UI.Stack>
          <UI.Button
            data-testid="org-access-invite-send"
            loading={busy}
            type="submit"
          >
            {translate("settings.orgAccess.invite.send")}
          </UI.Button>
        </UI.Stack>
      </form>
    )
    : null;
  const inviteAction = (
    <UI.Button
      data-testid="org-access-invite"
      onClick={() => setInvite((value) => ({ ...value, open: !value.open }))}
      type="button"
    >
      {translate("settings.orgAccess.invite.action")}
    </UI.Button>
  );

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
            {
              label: page === "service-accounts"
                ? translate("settings.orgAccess.serviceAccounts.title")
                : translate("settings.orgAccess.title"),
            },
          ]}
        />
      </ShellSlot>
      <UI.AccessSettings
        data-testid="org-access"
        tabs={showSections && pageState === "default" && page === "members"
          ? (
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
                  label: pendingInvitations.length > 0
                    ? translate("settings.orgAccess.tab.invitationsCount", {
                      count: pendingInvitations.length,
                    })
                    : translate("settings.orgAccess.tab.invitations"),
                  content: null,
                },
              ]}
              variant="route"
            />
          )
          : null}
        title={page === "service-accounts"
          ? translate("settings.orgAccess.serviceAccounts.title")
          : translate("settings.orgAccess.title")}
        description={pageState === "default" && !refused && !loading
          ? translate(
            page === "service-accounts"
              ? "settings.orgAccess.serviceAccounts.description"
              : "settings.orgAccess.description",
            { organization: organizationName },
          )
          : undefined}
        summary={showSections && pageState === "default" &&
            !regionsLoading["org-access-members"]
          ? translate("settings.orgAccess.summary", {
            people: humans.length,
          })
          : undefined}
        // Inviting people belongs to Members; the service accounts page has
        // no people to invite, so the header action would be a lie there.
        actions={showSections && page === "members" ? inviteAction : null}
        state={pageState}
        status={pageState === "loading"
          ? {
            testId: "org-access-loading",
            label: translate("settings.orgAccess.loading"),
          }
          : pageState === "error"
          ? {
            testId: "org-access-error",
            title: members.isError
              ? translate("settings.orgAccess.error.membersTitle")
              : translate("settings.orgAccess.error.title"),
            description: members.isError
              ? translate("settings.orgAccess.error.membersDescription")
              : translate("settings.orgAccess.error.description"),
            descriptionShort: members.isError
              ? translate("settings.orgAccess.error.membersShort")
              : undefined,
            action: (
              <UI.Button onClick={reloadAll} type="button">
                {translate("settings.orgAccess.error.retry")}
              </UI.Button>
            ),
          }
          : undefined}
        notice={
          <>
            {waitingOffline ? <OfflineRead page /> : null}
            {refused
              ? (
                <NoAccess
                  page={page === "service-accounts"
                    ? translate("settings.orgAccess.serviceAccounts.title")
                    : translate("settings.orgAccess.title")}
                />
              )
              : forbidden
              ? (
                <UI.AlertBanner
                  tone="warning"
                  data-testid="org-access-forbidden"
                >
                  {translate("settings.orgAccess.forbidden")}
                </UI.AlertBanner>
              )
              : null}
            {notice && editing === null
              ? (
                <UI.AlertBanner
                  data-testid="org-access-notice"
                  tone={notice.tone}
                  onDismiss={() => setNotice(null)}
                >
                  {notice.text}
                </UI.AlertBanner>
              )
              : null}
          </>
        }
        sections={([{
          id: "org-access-members",
          testId: "org-access-members",
          title: translate("settings.orgAccess.members.heading"),
          columnHeaders: [
            translate("settings.orgAccess.column.member"),
            <UI.Inline gap="compact" key="role">
              {translate("settings.orgAccess.column.role")}
              <UI.HelpTip
                label={translate("settings.orgAccess.column.role")}
              >
                {translate("settings.orgAccess.help.role")}
              </UI.HelpTip>
            </UI.Inline>,
            translate("settings.orgAccess.column.appliesTo"),
            "",
          ],
          titleHelp: (
            <UI.HelpTip
              label={translate("settings.orgAccess.column.role")}
            >
              {translate("settings.orgAccess.help.role")}
            </UI.HelpTip>
          ),
          titleHelpPhoneOnly: true,
          titleDetail: translate("settings.orgAccess.members.count", {
            count: humans.length,
          }),
          // A count that reads like an action should be one: it goes to the
          // section it counts (#233 fix 8).
          phoneLayout: "block",
          rows: memberRows,
          children: inviteForm,
        }, {
          id: "org-access-invitations",
          testId: "org-access-invitations",
          title: translate("settings.orgAccess.invitations.title"),
          columnHeaders: [
            translate("settings.orgAccess.column.email"),
            translate("settings.orgAccess.column.role"),
            translate("settings.orgAccess.column.expires"),
            "",
          ],
          phoneLayout: "block",
          rows: invitationRows,
          before: inviteForm,
          empty: translate("settings.orgAccess.invitations.none"),
        }, {
          id: "org-access-personal-tokens",
          testId: "org-access-personal-tokens",
          title: translate(personalTitleKey),
          columnHeaders: [
            translate("settings.orgAccess.column.token"),
            ...(isAdmin ? [translate("settings.orgAccess.column.owner")] : []),
            translate("settings.orgAccess.column.expires"),
            "",
          ],
          titleHelp: (
            <UI.HelpTip
              label={translate(personalTitleKey)}
            >
              {translate(
                isAdmin
                  ? "settings.orgAccess.personal.helpAdmin"
                  : "settings.orgAccess.personal.help",
              )}
            </UI.HelpTip>
          ),
          phoneLayout: "block",
          columns: "detail",
          actions: (
            <UI.Button
              data-testid="org-access-new-personal-token"
              onClick={(event) => {
                tokenOpener.current = event.currentTarget;
                setTokenDraft({
                  ...CLOSED_TOKEN_DRAFT,
                  open: true,
                  principalId: SELF_TOKEN_OWNER,
                });
              }}
              type="button"
              variant="secondary"
            >
              {translate("settings.orgAccess.personal.new")}
            </UI.Button>
          ),
          rows: personalTokenRows,
          callout: created !== null && !serviceIds.has(created.principalId)
            ? createdCallout
            : undefined,
          children: personalDraft ? tokenForm : null,
          empty: translate("settings.orgAccess.personal.none"),
          emptyHelp: translate("settings.orgAccess.personal.emptyHelp"),
        }, {
          id: "org-access-accounts",
          testId: "org-access-accounts",
          title: translate("settings.orgAccess.accounts.title"),
          columnHeaders: [
            translate("settings.orgAccess.column.account"),
            translate("settings.orgAccess.column.role"),
            ...(isAdmin
              ? [translate("settings.orgAccess.column.createdBy")]
              : [translate("settings.orgAccess.column.token")]),
            "",
          ],
          titleHelp: (
            <UI.HelpTip
              label={translate("settings.orgAccess.accounts.title")}
            >
              {translate("settings.orgAccess.help.accounts")}
            </UI.HelpTip>
          ),
          phoneLayout: "block",
          // A member sees only what they created, and is told so.
          emptyHelp: isAdmin
            ? undefined
            : translate("settings.orgAccess.accounts.memberScope"),
          actions: (
            <>
              <UI.Button
                data-testid="org-access-new-account"
                onClick={() =>
                  setAccountDraft((value) => ({
                    ...value,
                    open: !value.open,
                  }))}
                type="button"
                variant="secondary"
              >
                {translate("settings.orgAccess.account.new")}
              </UI.Button>
              <UI.Button
                aria-describedby={serviceAccounts.length === 0
                  ? "org-access-new-token-why"
                  : undefined}
                data-testid="org-access-new-token-action"
                disabled={serviceAccounts.length === 0}
                title={serviceAccounts.length === 0
                  ? translate("settings.orgAccess.token.needsAccount")
                  : undefined}
                onClick={(event) => {
                  tokenOpener.current = event.currentTarget;
                  setTokenDraft((value) =>
                    value.open && value.principalId !== SELF_TOKEN_OWNER
                      ? CLOSED_TOKEN_DRAFT
                      : {
                        ...CLOSED_TOKEN_DRAFT,
                        open: true,
                        principalId: serviceAccounts[0]?.id ?? "",
                      }
                  );
                }}
                type="button"
                variant="secondary"
              >
                {translate("settings.orgAccess.token.new")}
              </UI.Button>
              {serviceAccounts.length === 0
                ? (
                  <UI.VisuallyHidden id="org-access-new-token-why">
                    {translate("settings.orgAccess.token.needsAccount")}
                  </UI.VisuallyHidden>
                )
                : null}
            </>
          ),
          rows: accountRows,
          empty: translate("settings.orgAccess.accounts.none"),
          callout: created !== null && serviceIds.has(created.principalId)
            ? createdCallout
            : undefined,
          children: (
            <>
              {accountForm}
              {personalDraft ? null : tokenForm}
            </>
          ),
        }, {
          id: "org-access-clients",
          testId: "org-access-clients",
          title: translate("settings.orgAccess.clients.title"),
          columnHeaders: [
            translate("settings.orgAccess.column.client"),
            translate("settings.orgAccess.column.authorized"),
            "",
            "",
          ],
          titleHelp: (
            <UI.HelpTip
              label={translate("settings.orgAccess.clients.title")}
            >
              {translate("settings.orgAccess.help.clients")}
            </UI.HelpTip>
          ),
          columns: "detail",
          phoneLayout: "block",
          rows: clientRows,
          empty: clients.isError
            ? translate("settings.orgAccess.clients.error")
            : translate("settings.orgAccess.clients.none"),
          emptyHelp: clients.isError
            ? undefined
            : translate("settings.orgAccess.clients.emptyHelp"),
        }] satisfies UI.AccessSettingsSection[])
          .filter((section) => {
            if (refused) return false;
            if (waitingOffline) return false;
            const onServiceAccounts = section.id === "org-access-accounts" ||
              section.id === "org-access-personal-tokens";
            // Service accounts and tokens are their own page; Members and
            // Invitations share one, split by a tab (issue 233, owner-directed
            // split).
            // Clients stay on the Members page until 535 merges, then they
            // become a tab of Integrations (issue 233, owner-directed split).
            if (section.id === "org-access-clients") return page === "members";
            if (page === "service-accounts") return onServiceAccounts;
            if (onServiceAccounts) return false;
            return tab === "invitations"
              ? section.id === "org-access-invitations"
              : section.id !== "org-access-invitations";
          })
          .map(withRegionLoading)}
      >
      </UI.AccessSettings>

      <UI.Dialog
        data-testid="org-access-edit-dialog"
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        open={editing !== null}
        state={busy ? "submitting" : "open"}
        title={editing === null
          ? ""
          : translate("settings.orgAccess.member.editTitle", {
            name: nameOf(editing.principalId),
          })}
        variant="form"
      >
        {editing === null ? null : (
          <>
            {notice
              ? (
                <UI.AlertBanner
                  data-testid="org-access-notice"
                  tone={notice.tone}
                  onDismiss={() => setNotice(null)}
                >
                  {notice.text}
                </UI.AlertBanner>
              )
              : null}
            <UI.Combobox
              label={translate("settings.orgAccess.member.role")}
              error={roleError ?? undefined}
              onChange={(event) => {
                setRoleError(null);
                setRoleDraft(event.target.value as Role);
              }}
              options={ROLES.map((role) => ({
                value: role,
                label: translate(ROLE_KEYS[role]),
              }))}
              value={roleDraft}
            />
            <UI.Button
              data-testid="org-access-role-save"
              disabled={roleDraft === editing.role}
              loading={busy}
              onClick={() => void saveRole()}
              type="button"
            >
              {translate("settings.orgAccess.member.saveRole")}
            </UI.Button>
            <UI.Heading level="section">
              {translate("settings.orgAccess.binding.title")}
            </UI.Heading>
            <UI.Text variant="muted">
              {translate("settings.orgAccess.binding.help")}
            </UI.Text>
            {editBindings.map((binding) => (
              <UI.Inline
                data-testid={`org-access-edit-binding-${binding.id}`}
                key={binding.id}
              >
                <UI.Text>
                  {`${
                    translate(SCOPE_TYPE_KEYS[binding.scopeType as ScopeType])
                  } · ${roleLabel(binding.roleKey)} · ${
                    resourceName(binding.scopeType, binding.scopeId)
                  }`}
                </UI.Text>
                <UI.Button
                  aria-label={`${
                    translate("settings.orgAccess.binding.remove")
                  } ${resourceName(binding.scopeType, binding.scopeId)}`}
                  onClick={() =>
                    setConfirm({
                      kind: "removeBinding",
                      binding,
                      name: resourceName(binding.scopeType, binding.scopeId),
                    })}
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
                setBindingDraft((value) => ({
                  ...value,
                  role: event.target.value as BindingRole,
                }))}
              options={BINDING_ROLES.map((role) => ({
                value: role,
                label: translate(ROLE_KEYS[role]),
              }))}
              value={bindingDraft.role}
            />
            <UI.Combobox
              label={translate("settings.orgAccess.binding.type")}
              onChange={(event) =>
                setBindingDraft((value) => ({
                  ...value,
                  type: event.target.value as ScopeType,
                  scopeId: "",
                }))}
              options={SCOPE_TYPES.map((type) => ({
                value: type,
                label: translate(SCOPE_TYPE_KEYS[type]),
              }))}
              value={bindingDraft.type}
            />
            <UI.Combobox
              label={translate("settings.orgAccess.binding.resource")}
              onChange={(event) =>
                setBindingDraft((value) => ({
                  ...value,
                  scopeId: event.target.value,
                }))}
              options={[
                {
                  value: "",
                  label: translate("settings.orgAccess.binding.choose"),
                },
                ...resourceOptions(bindingDraft.type),
              ]}
              value={bindingDraft.scopeId}
            />
            <UI.Button
              data-testid="org-access-binding-add"
              loading={busy}
              onClick={() => void addBinding()}
              type="button"
              variant="outline"
            >
              {translate("settings.orgAccess.binding.add")}
            </UI.Button>
            <UI.Divider />
            <UI.Button
              data-testid="org-access-member-remove"
              onClick={() =>
                setConfirm({
                  kind: "removeMember",
                  membership: editing,
                  name: nameOf(editing.principalId),
                })}
              type="button"
              variant="destructive"
            >
              {translate("settings.orgAccess.member.remove")}
            </UI.Button>
          </>
        )}
      </UI.Dialog>

      <UI.AlertDialog
        data-testid="org-access-confirm"
        cancelAction={
          <UI.Button
            onClick={() => setConfirm(null)}
            type="button"
            variant="quiet"
          >
            {confirmCopy?.dismiss ?? translate("settings.orgAccess.cancel")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            data-testid="org-access-confirm-action"
            loading={busy}
            onClick={() => void runConfirmed()}
            type="button"
            variant="destructive"
          >
            {confirmCopy?.action ?? ""}
          </UI.Button>
        }
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        open={confirm !== null}
        state={busy ? "confirming" : "open"}
        title={confirmCopy?.title ?? ""}
      >
        {confirmCopy?.body}
      </UI.AlertDialog>
    </>
  );
}
