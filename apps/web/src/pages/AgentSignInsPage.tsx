import type { MessageArguments, MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useBakeryApi } from "../api/context.tsx";
import type { ProviderSignIn } from "../api/client.ts";
import {
  effectiveAccessQueryOptions,
  providerSignInsQueryOptions,
} from "../api/query.ts";
import * as organizationSelection from "../app/organization-selection.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import {
  agentNameKey,
  changeLine,
  planLabel,
  searchText,
  SIGN_IN_PAGE_SIZE,
  SIGN_IN_STATUS_KEY,
  SIGN_IN_STATUS_TONE,
  type SignInFilter,
  signInMenu,
  type SignInMenuId,
  statusOfFilter,
} from "./agent-sign-ins.ts";
import { AccountMenu } from "./MachineAccounts.tsx";
import { changedWhen } from "./library/skills-state.ts";

type Say = (key: string, values?: MessageArguments) => string;
type Pending = Readonly<{ kind: "turnOff" | "signOut"; row: ProviderSignIn }>;

function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

export function AgentSignInsPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const me = useSession().identity?.principalId ?? null;
  useRestoreOrganizationScope();
  const say: Say = (key, values) => translate(key as MessageKey, values);
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, { ...scope, organizationId }),
    retry: false,
  });
  const isAdmin = access.data?.role === "admin";
  const checking = organizationId === null ? restoring : access.isPending;
  const forbidden = !checking && organizationId !== null &&
    (access.isError || (access.data !== undefined && !isAdmin));

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SignInFilter>("all");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const settledSearch = useDebounced(search, 250);
  const listing = {
    q: searchText(settledSearch),
    status: statusOfFilter(filter),
  };
  const list = useInfiniteQuery({
    ...providerSignInsQueryOptions(
      api,
      { ...scope, organizationId },
      listing,
      SIGN_IN_PAGE_SIZE,
    ),
    enabled: isAdmin && organizationId !== null,
  });
  const rows = (list.data?.pages ?? []).flatMap((page) => page.items);
  const filtering = listing.q !== undefined || listing.status !== undefined;

  const changed = async () => {
    await queryClient.invalidateQueries({
      queryKey: ["workerProviderBindings"],
      refetchType: "all",
    });
    await list.refetch();
  };
  const act = async (
    row: ProviderSignIn,
    run: () => Promise<{ readonly ok: boolean }>,
  ) => {
    if (organizationId === null || busyId !== null) return;
    setBusyId(row.id);
    setFailed(false);
    try {
      const result = await run();
      if (!result.ok) {
        setFailed(true);
        return;
      }
      setPending(null);
      await changed();
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };
  const turnOn = (row: ProviderSignIn) =>
    organizationId === null
      ? Promise.resolve()
      : act(row, () =>
        api.workerProviderBindings.enable({
          organizationId,
          workerId: row.workerHostId,
          bindingId: row.id,
          idempotencyKey: crypto.randomUUID(),
        }));
  const confirm = () => {
    if (pending === null || organizationId === null) return Promise.resolve();
    const { kind, row } = pending;
    return act(
      row,
      () =>
        kind === "turnOff"
          ? api.workerProviderBindings.disable({
            organizationId,
            workerId: row.workerHostId,
            bindingId: row.id,
            idempotencyKey: crypto.randomUUID(),
          })
          : api.workerProviderBindings.signOut({
            organizationId,
            workerId: row.workerHostId,
            bindingId: row.id,
            idempotencyKey: crypto.randomUUID(),
          }),
    );
  };

  const agentOf = (row: ProviderSignIn) => {
    const key = agentNameKey(row.agentKey);
    return key === null ? row.agentKey : say(key);
  };
  const personOf = (row: ProviderSignIn) =>
    row.mine ? say("settings.signIns.you") : row.personName;
  const badge = (row: ProviderSignIn) => (
    <UI.Badge tone={SIGN_IN_STATUS_TONE[row.status]}>
      {say(SIGN_IN_STATUS_KEY[row.status])}
    </UI.Badge>
  );
  const machineLink = (row: ProviderSignIn) => (
    <Link
      to="/machines/$machineId/accounts"
      params={{ machineId: row.workerHostId }}
      search={{}}
    >
      {row.machineName}
    </Link>
  );
  const lineOf = (row: ProviderSignIn) => {
    const words = changeLine(
      row,
      me,
      (value) =>
        value === null
          ? say("machines.never")
          : changedWhen(value, new Date(), locale, timeZone),
    );
    return words === null ? null : say(words.key, words.values);
  };
  const planOf = (row: ProviderSignIn) =>
    planLabel(row) ?? say("settings.signIns.planUnknown");
  const checkedOf = (row: ProviderSignIn) =>
    row.lastCheckedAt === null
      ? say("machines.accounts.neverChecked")
      : changedWhen(row.lastCheckedAt, new Date(), locale, timeZone);
  const checkedLine = (row: ProviderSignIn) =>
    row.lastCheckedAt === null
      ? say("machines.accounts.neverChecked")
      : say("machines.accounts.checked", { time: checkedOf(row) });
  const menuLabel = (id: SignInMenuId) => say(`settings.signIns.menu.${id}`);
  const menu = (row: ProviderSignIn) => {
    if (row.mine) {
      return (
        <Link
          to="/machines/$machineId/accounts"
          params={{ machineId: row.workerHostId }}
          search={{}}
        >
          {say("settings.signIns.openAccounts")}
        </Link>
      );
    }
    const items = signInMenu(row).map((id) => ({
      id,
      label: menuLabel(id),
      disabled: busyId !== null,
    }));
    const account = say("settings.signIns.moreNamed", {
      person: row.personName,
      agent: agentOf(row),
    });
    return (
      <AccountMenu
        label={account}
        trigger={
          <>
            {say("machines.accounts.more")}
            <UI.VisuallyHidden>
              {say("settings.signIns.moreAbout", {
                person: row.personName,
                agent: agentOf(row),
              })}
            </UI.VisuallyHidden>
          </>
        }
        items={items}
        onSelect={(id) => {
          setFailed(false);
          if (id === "turnOn") void turnOn(row);
          else {setPending({
              kind: id === "turnOff" ? "turnOff" : "signOut",
              row,
            });}
        }}
      />
    );
  };

  const body = list.isError
    ? (
      <UI.InlineNotice tone="error">
        {say("settings.signIns.loadFailed")}{" "}
        <UI.Button variant="secondary" onClick={() => void list.refetch()}>
          {say("machines.accounts.retry")}
        </UI.Button>
      </UI.InlineNotice>
    )
    : list.isPending
    ? (
      <UI.Stack gap="compact">
        <UI.Skeleton shape="text" />
        <UI.Skeleton shape="text" />
        <UI.Skeleton shape="text" />
      </UI.Stack>
    )
    : rows.length === 0
    ? filtering
      ? (
        <UI.Stack gap="compact">
          <UI.Text>{say("settings.signIns.noMatch")}</UI.Text>
          <UI.Button
            variant="secondary"
            onClick={() => {
              setSearch("");
              setFilter("all");
            }}
          >
            {say("settings.signIns.clear")}
          </UI.Button>
        </UI.Stack>
      )
      : (
        <UI.EmptyState
          span="column"
          title={say("settings.signIns.empty.title")}
          description={say("settings.signIns.empty.body")}
          action={
            <Link to="/machines">{say("settings.signIns.empty.action")}</Link>
          }
        />
      )
    : phone
    ? (
      <UI.Stack
        gap="none"
        role="list"
        aria-label={say("settings.signIns.caption")}
      >
        {rows.map((row) => (
          <div key={row.id} role="listitem" data-sign-in={row.id}>
            <UI.StackedRow
              flush
              title={`${personOf(row)} · ${agentOf(row)}`}
              status={badge(row)}
            >
              <UI.Text variant="caption">
                {machineLink(row)} · {planOf(row)}
              </UI.Text>
              {lineOf(row) === null
                ? null
                : <UI.Text variant="caption">{lineOf(row)}</UI.Text>}
              <UI.Text variant="caption">{checkedLine(row)}</UI.Text>
              {menu(row)}
            </UI.StackedRow>
          </div>
        ))}
      </UI.Stack>
    )
    : (
      <UI.DataTable<ProviderSignIn>
        caption={say("settings.signIns.caption")}
        captionHidden
        variant="ruled"
        rowSize="double"
        rows={rows}
        state="ready"
        emptyMessage={say("settings.signIns.noMatch")}
        getRowKey={(row) => row.id}
        getRowAttributes={(row) => ({ "data-sign-in": row.id })}
        columns={[
          {
            id: "person",
            header: say("settings.signIns.col.person"),
            cell: (row) => (
              <UI.CellStack
                title={personOf(row)}
                detail={lineOf(row) ?? undefined}
              />
            ),
          },
          {
            id: "agent",
            header: say("settings.signIns.col.agent"),
            cell: agentOf,
          },
          {
            id: "plan",
            header: say("settings.signIns.col.plan"),
            cell: planOf,
          },
          {
            id: "machine",
            header: say("settings.signIns.col.machine"),
            cell: machineLink,
          },
          {
            id: "status",
            header: say("settings.signIns.col.status"),
            cell: badge,
          },
          {
            id: "checked",
            width: "14%",
            header: say("settings.signIns.col.checked"),
            cell: checkedOf,
          },
          {
            id: "action",
            width: "14%",
            align: "end" as const,
            header: say("settings.signIns.col.action"),
            cell: menu,
          },
        ]}
      />
    );

  const loadMore = list.hasNextPage
    ? (
      <UI.Button
        variant="secondary"
        disabled={list.isFetchingNextPage}
        onClick={() => void list.fetchNextPage()}
      >
        {say("settings.signIns.more")}
      </UI.Button>
    )
    : null;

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
            { label: translate("shell.navigation.agentSignIns") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="agent-sign-ins">
        <UI.AccessSettings
          title={say("settings.signIns.title")}
          description={say("settings.signIns.lead")}
        >
          {checking
            ? (
              <UI.AlertBanner tone="information">
                {say("settings.signIns.loading")}
              </UI.AlertBanner>
            )
            : forbidden
            ? (
              <UI.AlertBanner
                tone="warning"
                data-testid="agent-sign-ins-forbidden"
              >
                {say("settings.signIns.forbidden")}
              </UI.AlertBanner>
            )
            : (
              <UI.Stack gap="standard">
                <UI.Inline gap="standard">
                  <UI.SearchField
                    id="agent-sign-ins-search"
                    name="agent-sign-ins-search"
                    aria-label={say("settings.signIns.search")}
                    placeholder={say("settings.signIns.searchPlaceholder")}
                    maxLength={200}
                    value={search}
                    onChange={(event) => setSearch(event.currentTarget.value)}
                  />
                  <UI.Combobox
                    appearance="filter"
                    label={say("settings.signIns.filter.label")}
                    value={filter}
                    onChange={(event) =>
                      setFilter(event.target.value as SignInFilter)}
                    options={(["all", "attention", "off"] as const).map((
                      id,
                    ) => ({
                      value: id,
                      label: say(`settings.signIns.filter.${id}`),
                    }))}
                  />
                </UI.Inline>
                {failed && pending === null
                  ? (
                    <UI.InlineNotice tone="error">
                      {say("settings.signIns.actionFailed")}
                    </UI.InlineNotice>
                  )
                  : null}
                {body}
                {loadMore}
              </UI.Stack>
            )}
        </UI.AccessSettings>
        {pending === null ? null : (
          <UI.AlertDialog
            open
            onOpenChange={(next) =>
              !next && busyId === null && setPending(null)}
            state={busyId === null ? "open" : "confirming"}
            title={say(`settings.signIns.${pending.kind}.title`, {
              person: pending.row.personName,
              agent: agentOf(pending.row),
            })}
            cancelAction={
              <UI.Button
                variant="secondary"
                onClick={() => setPending(null)}
              >
                {say("core.actions.cancel")}
              </UI.Button>
            }
            confirmAction={
              <UI.Button
                variant="primary"
                disabled={busyId !== null}
                onClick={() => void confirm()}
              >
                {say(`settings.signIns.${pending.kind}.confirm`)}
              </UI.Button>
            }
          >
            <UI.Stack gap="compact">
              <UI.Text>
                {say(`settings.signIns.${pending.kind}.body`, {
                  person: pending.row.personName,
                  agent: agentOf(pending.row),
                  machine: pending.row.machineName,
                })}
              </UI.Text>
              {failed
                ? (
                  <UI.InlineNotice tone="error">
                    {say("settings.signIns.actionFailed")}
                  </UI.InlineNotice>
                )
                : null}
            </UI.Stack>
          </UI.AlertDialog>
        )}
      </UI.SettingsContent>
    </>
  );
}
