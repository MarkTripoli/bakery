import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import type {
  AccessTokenRecord,
  PrincipalRecord,
} from "../../api/access-client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  organizationQueryOptions,
} from "../../api/query.ts";
import { isForbiddenFailure } from "../../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import * as organizationSelection from "../../app/organization-selection.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useRestoreOrganizationScope } from "../../app/restore-organization.ts";
import { useSession } from "../../app/session-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../../shell/breadcrumb-paths.ts";
import { LoadingRows } from "../../shell/loading-rows.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import { ShellActiveNavigation, ShellSlot } from "../../shell/shell-slots.tsx";
import {
  bindingLine,
  PAGE_LIMIT,
  roleLabel,
  shortId,
} from "../people/people-shared.ts";
import { useAccessActions } from "../people/use-access-actions.ts";
import { useAccessReads } from "../people/use-access-reads.ts";
import { CopyTokenDialog } from "./CopyTokenDialog.tsx";
import { type AccountDraft, NewAccountDialog } from "./NewAccountDialog.tsx";
import { NewTokenDialog, type TokenDraft } from "./NewTokenDialog.tsx";
import { TokenList } from "./TokenList.tsx";

type Tab = "accounts" | "personal";

type Revocation = {
  readonly token: AccessTokenRecord;
  readonly owner?: string;
};

const DAY_MS = 86_400_000;
const NEW_ACCOUNT: AccountDraft = { name: "", role: "developer" };
const newToken = (account: TokenDraft["account"]): TokenDraft => ({
  account,
  name: "",
  scope: "bakery:read",
  days: 30,
});

export function ServiceAccountsPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const scoped = { ...scope, organizationId };
  const phone = useShellViewport() === "phone";
  const refuses = useAccessRefusal();
  const offline = useOffline();
  const myPrincipalId = useSession().identity?.principalId ?? null;

  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scoped),
    retry: false,
  });
  const organization = useQuery(organizationQueryOptions(api, scoped));
  const isAdmin = access.data?.role === "admin";
  const enabled = organizationId !== null && access.data !== undefined;
  const reads = useAccessReads(scoped, enabled);
  const {
    applications,
    bindings,
    bindingsOf,
    members,
    people,
    principals,
    repositories,
    resourceName,
  } = reads;
  const tokens = useQuery(
    reads.read("tokens", (id, signal) =>
      api.access.tokens.list({
        organizationId: id,
        limit: PAGE_LIMIT,
        signal,
      })),
  );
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

  const [tab, setTab] = useState<Tab>("accounts");
  const [accountDraft, setAccountDraft] = useState<AccountDraft | null>(null);
  const [tokenDraft, setTokenDraft] = useState<TokenDraft | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [revocation, setRevocation] = useState<Revocation | null>(null);

  const resetForms = () => {
    setInvalid(false);
    setNotice(null);
  };
  const openAccount = () => {
    resetForms();
    setAccountDraft(NEW_ACCOUNT);
  };
  const openToken = (account: TokenDraft["account"]) => {
    resetForms();
    setTokenDraft(newToken(account));
  };
  const closeForms = () => {
    resetForms();
    setAccountDraft(null);
    setTokenDraft(null);
  };

  const createAccount = async () => {
    if (organizationId === null || accountDraft === null) return;
    const name = accountDraft.name.trim();
    setInvalid(name === "");
    if (name === "") return;
    const ok = await act(
      () =>
        api.access.principals.create({
          organizationId,
          input: {
            displayName: name,
            role: accountDraft.role === "none" ? null : accountDraft.role,
          },
          idempotencyKey: intent.keyFor(
            `account:${name}:${accountDraft.role}`,
          ),
        }),
      "settings.orgAccess.account.created",
      "settings.orgAccess.account.failed",
      ["principals", "members"],
    );
    if (ok) setAccountDraft(null);
  };

  const createToken = async () => {
    if (organizationId === null || tokenDraft === null || busy) return;
    const name = tokenDraft.name.trim();
    setInvalid(name === "");
    if (name === "") return;
    setBusy(true);
    setNotice(null);
    try {
      const principalId = tokenDraft.account?.id;
      const result = await api.access.tokens.create({
        organizationId,
        input: {
          ...(principalId === undefined ? {} : { principalId }),
          name,
          scopes: [tokenDraft.scope],
          expiresAt: new Date(Date.now() + tokenDraft.days * DAY_MS)
            .toISOString(),
        },
        idempotencyKey: intent.keyFor(
          `token:${
            principalId ?? "self"
          }:${name}:${tokenDraft.scope}:${tokenDraft.days}`,
        ),
      });
      if (result.ok) {
        intent.reset();
        setSecret(result.data.secret);
        setTokenDraft(null);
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

  const revoke = async () => {
    if (revocation === null || organizationId === null) return;
    const { token } = revocation;
    await act(
      () =>
        api.access.tokens.revoke({
          organizationId,
          tokenId: token.id,
          version: token.version,
          idempotencyKey: intent.keyFor(`revoke:${token.id}`),
        }),
      "settings.orgAccess.token.revoked",
      "settings.orgAccess.token.revokeFailed",
      ["tokens"],
    );
    setRevocation(null);
  };

  const loadQueries = [
    members,
    principals,
    tokens,
    bindings,
    applications,
    repositories,
  ];
  const loading = organizationId === null ? restoring : access.isPending;
  const waitingOffline = loading && offline;
  const refused = !loading &&
    [access, members].some((query) => query.isError && refuses(query.error));
  const forbidden = !loading && organizationId !== null &&
    (access.isError ||
      [principals, tokens].some((query) =>
        query.isError && isForbiddenFailure(query.error)
      ));
  const failed = loadQueries.some((query) => query.isError);
  const ready = !loading && !forbidden && !refused && !failed;
  const pending = (...queries: readonly { readonly isPending: boolean }[]) =>
    enabled && queries.some((query) => query.isPending);
  const reloadAll = () => {
    void access.refetch();
    for (const query of loadQueries) void query.refetch();
  };

  const serviceAccounts = (principals.data?.items ?? []).filter((item) =>
    item.principalType === "service"
  );
  const serviceIds = new Set(serviceAccounts.map((account) => account.id));
  const liveTokens = (tokens.data?.items ?? []).filter((item) =>
    item.revokedAt === null
  );
  const personalTokens = liveTokens.filter((token) =>
    !serviceIds.has(token.principalId)
  );
  const nameOf = (principalId: string) =>
    people.get(principalId)?.displayName ?? shortId(principalId);
  const ownerOf = (token: AccessTokenRecord) =>
    token.principalId === myPrincipalId
      ? translate("settings.orgAccess.personal.ownerYou")
      : nameOf(token.principalId);

  const accessLine = (account: PrincipalRecord) => {
    const role =
      (members.data?.items ?? []).find((item) =>
        item.principalId === account.id
      )?.role ?? null;
    const own = bindingsOf(account.id);
    const resourceOnly = (role === null || role === "guest") && own.length > 0;
    const grant = resourceOnly
      ? own.map((binding) => bindingLine(translate, binding, resourceName))
        .join(", ")
      : `${translate("settings.orgAccess.scope.organization")} · ${
        roleLabel(translate, role)
      }`;
    const creator = isAdmin
      ? translate("settings.orgAccess.account.createdBy", {
        name: people.get(account.createdByPrincipalId ?? "")?.displayName ??
          translate("settings.orgAccess.account.createdByUnknown"),
      })
      : null;
    return creator === null ? grant : `${grant} · ${creator}`;
  };

  const skeleton = (testId: string, label: string) => (
    <UI.Panel>
      <LoadingRows data-testid={testId} label={label} rows={3} />
    </UI.Panel>
  );
  const regionSkeleton = (testId: string) => (
    <LoadingArea>
      {skeleton(testId, translate("settings.orgAccess.regionLoading"))}
    </LoadingArea>
  );
  const footnote = (text: string) => <UI.Text variant="muted">{text}</UI.Text>;

  const accountPanel = (account: PrincipalRecord) => {
    const own = liveTokens.filter((token) => token.principalId === account.id);
    return (
      <UI.Panel
        data-testid={`org-access-account-${account.id}`}
        key={account.id}
      >
        <UI.PanelHead
          action={
            <UI.Button
              aria-label={translate("settings.orgAccess.token.newFor", {
                account: account.displayName,
              })}
              data-testid={`org-access-new-token-${account.id}`}
              onClick={() =>
                openToken({ id: account.id, name: account.displayName })}
              type="button"
              variant="secondary"
            >
              {translate("settings.orgAccess.token.new")}
            </UI.Button>
          }
          title={
            <UI.Inline gap="compact">
              <span>{account.displayName}</span>
              {account.disabledAt === null ? null : (
                <UI.Badge>
                  {translate("settings.orgAccess.member.inactive")}
                </UI.Badge>
              )}
            </UI.Inline>
          }
        />
        <UI.Text variant="muted">{accessLine(account)}</UI.Text>
        {own.length === 0
          ? (
            <UI.Text variant="muted">
              {translate("settings.orgAccess.token.none")}
            </UI.Text>
          )
          : (
            <TokenList
              busy={busy}
              caption={translate("settings.orgAccess.token.listFor", {
                account: account.displayName,
              })}
              onRevoke={(token) => setRevocation({ token })}
              phone={phone}
              revokeTestId={(token) => `org-access-revoke-${token.id}`}
              rows={own}
              rowTestId={(token) => `org-access-token-${token.id}`}
            />
          )}
      </UI.Panel>
    );
  };

  const accountsBody = (
    <UI.Stack data-testid="org-access-accounts" gap="standard">
      {pending(principals, tokens, members)
        ? regionSkeleton("org-access-accounts-loading")
        : serviceAccounts.length === 0
        ? (
          <UI.Panel>
            <UI.EmptyState
              description={translate("settings.orgAccess.help.accounts")}
              layout="centered"
              title={translate("settings.orgAccess.accounts.none")}
            />
          </UI.Panel>
        )
        : (
          <>
            {serviceAccounts.map(accountPanel)}
            {footnote(translate("settings.orgAccess.help.accounts"))}
          </>
        )}
      {isAdmin
        ? null
        : footnote(translate("settings.orgAccess.accounts.memberScope"))}
    </UI.Stack>
  );

  const personalBody = (
    <UI.Stack data-testid="org-access-personal-tokens" gap="standard">
      {pending(principals, tokens)
        ? regionSkeleton("org-access-personal-tokens-loading")
        : (
          <UI.Panel>
            {personalTokens.length === 0
              ? (
                <UI.EmptyState
                  description={translate(
                    "settings.orgAccess.personal.emptyHelp",
                  )}
                  layout="centered"
                  title={translate("settings.orgAccess.personal.none")}
                />
              )
              : (
                <TokenList
                  busy={busy}
                  caption={translate(
                    isAdmin
                      ? "settings.orgAccess.personal.titleAdmin"
                      : "settings.orgAccess.personal.title",
                  )}
                  onRevoke={(token) =>
                    setRevocation(
                      token.principalId === myPrincipalId
                        ? { token }
                        : { token, owner: nameOf(token.principalId) },
                    )}
                  ownerOf={isAdmin ? ownerOf : undefined}
                  phone={phone}
                  revokeTestId={(token) =>
                    `org-access-revoke-personal-${token.id}`}
                  rows={personalTokens}
                  rowTestId={(token) => `org-access-personal-token-${token.id}`}
                />
              )}
          </UI.Panel>
        )}
      {footnote(translate(
        isAdmin
          ? "settings.orgAccess.personal.helpAdmin"
          : "settings.orgAccess.personal.help",
      ))}
    </UI.Stack>
  );

  const dialogOpen = accountDraft !== null || tokenDraft !== null;
  const dialogNotice = notice?.tone === "error" ? notice : null;

  const tabs = (
    <UI.Tabs
      aria-label={translate("settings.orgAccess.serviceAccounts.title")}
      onSelect={(id) => setTab(id === "personal" ? "personal" : "accounts")}
      selectedId={tab}
      tabs={[
        {
          id: "accounts",
          label: translate("settings.orgAccess.serviceAccounts.tab"),
          content: accountsBody,
        },
        {
          id: "personal",
          label: translate(
            isAdmin
              ? "settings.orgAccess.personal.titleAdmin"
              : "settings.orgAccess.personal.title",
          ),
          content: personalBody,
        },
      ]}
      variant="view"
    />
  );

  const body = waitingOffline
    ? <OfflineRead page />
    : loading
    ? (
      <LoadingArea page>
        {skeleton(
          "org-access-loading",
          translate("settings.orgAccess.loading"),
        )}
      </LoadingArea>
    )
    : refused
    ? (
      <UI.Panel>
        <NoAccess
          page={translate("settings.orgAccess.serviceAccounts.title")}
        />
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
          layout="centered"
          title={members.isError
            ? translate("settings.orgAccess.error.membersTitle")
            : translate("settings.orgAccess.error.title")}
        />
      </UI.Panel>
    )
    : (
      <UI.Stack gap="standard">
        {notice && !dialogOpen
          ? (
            <UI.InlineNotice
              data-testid="org-access-notice"
              onDismiss={() => setNotice(null)}
              tone={notice.tone}
            >
              {notice.text}
            </UI.InlineNotice>
          )
          : null}
        {tabs}
      </UI.Stack>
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
            { label: translate("settings.orgAccess.serviceAccounts.title") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="org-access" variant="wide">
        <UI.PageHeader
          actions={ready
            ? tab === "accounts"
              ? (
                <UI.Button
                  data-testid="org-access-new-account"
                  onClick={openAccount}
                  type="button"
                >
                  {translate("settings.orgAccess.account.new")}
                </UI.Button>
              )
              : (
                <UI.Button
                  data-testid="org-access-new-personal-token"
                  onClick={() => openToken(null)}
                  type="button"
                >
                  {translate("settings.orgAccess.personal.new")}
                </UI.Button>
              )
            : undefined}
          description={organization.data
            ? translate("settings.orgAccess.serviceAccounts.description", {
              organization: organization.data.name,
            })
            : undefined}
          flush
          heroActions
          title={translate("settings.orgAccess.serviceAccounts.title")}
          variant="list"
        />
        {body}
      </UI.SettingsContent>
      <NewAccountDialog
        busy={busy}
        draft={accountDraft}
        invalid={invalid}
        notice={dialogNotice}
        onChange={setAccountDraft}
        onClose={closeForms}
        onCreate={() => void createAccount()}
      />
      <NewTokenDialog
        busy={busy}
        draft={tokenDraft}
        invalid={invalid}
        notice={dialogNotice}
        onChange={setTokenDraft}
        onClose={closeForms}
        onCreate={() => void createToken()}
      />
      <CopyTokenDialog onDone={() => setSecret(null)} secret={secret} />
      <UI.AlertDialog
        cancelAction={
          <UI.Button
            onClick={() => setRevocation(null)}
            type="button"
            variant="quiet"
          >
            {translate("settings.orgAccess.cancel")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            data-testid="org-access-confirm-action"
            loading={busy}
            onClick={() => void revoke()}
            type="button"
            variant="destructive"
          >
            {translate("settings.orgAccess.token.revokeLong")}
          </UI.Button>
        }
        data-testid="org-access-confirm"
        onOpenChange={(open) => {
          if (!open) setRevocation(null);
        }}
        open={revocation !== null}
        state={busy ? "confirming" : "open"}
        title={revocation?.owner === undefined
          ? translate("settings.orgAccess.confirm.revokeToken.title", {
            name: revocation?.token.name ?? "",
          })
          : translate("settings.orgAccess.confirm.revokePersonalToken.title", {
            name: revocation.owner,
            token: revocation.token.name,
          })}
      >
        {revocation?.owner === undefined
          ? translate("settings.orgAccess.confirm.revokeToken.body")
          : translate("settings.orgAccess.confirm.revokePersonalToken.body")}
      </UI.AlertDialog>
    </>
  );
}
