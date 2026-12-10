import type { MessageArguments, MessageKey } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useBakeryApi } from "../api/context.tsx";
import { RouterLink } from "../app/router-link.tsx";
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
import { AccountMenu } from "./AccountMenu.tsx";
import {
  agentNameKey,
  searchText,
  SIGN_IN_PAGE_SIZE,
  type SignInFilter,
  statusOfFilter,
} from "./agent-sign-ins.ts";
import {
  SignInChangeDialog,
  SignInRows,
  useSignInChanges,
} from "./SignInRows.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { useDebounced } from "../app/use-debounced.ts";

export function AgentSignInsPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const me = useSession().identity?.principalId ?? null;
  useRestoreOrganizationScope();
  const say = (key: string, values?: MessageArguments) =>
    translate(key as MessageKey, values);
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

  const changes = useSignInChanges(organizationId, async () => {
    await queryClient.invalidateQueries({
      queryKey: ["workerProviderBindings"],
      refetchType: "all",
    });
    await list.refetch();
  });

  const body = list.isError
    ? (
      <UI.Panel>
        <UI.ErrorState
          action={
            <UI.Button
              variant="secondary"
              onClick={() => void list.refetch()}
            >
              {say("machines.accounts.retry")}
            </UI.Button>
          }
          title={say("settings.signIns.loadFailed")}
        />
      </UI.Panel>
    )
    : list.isPending
    ? (
      <LoadingArea page>
        <UI.Panel>
          <UI.Stack gap="standard">
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
            <UI.Skeleton shape="row" />
          </UI.Stack>
        </UI.Panel>
      </LoadingArea>
    )
    : rows.length === 0
    ? filtering
      ? (
        <UI.Panel>
          <UI.EmptyState
            action={
              <UI.Button
                variant="secondary"
                onClick={() => {
                  setSearch("");
                  setFilter("all");
                }}
              >
                {say("settings.signIns.clear")}
              </UI.Button>
            }
            layout="centered"
            title={say("settings.signIns.noMatch")}
            variant="filtered"
          />
        </UI.Panel>
      )
      : (
        <UI.Panel>
          <UI.EmptyState
            layout="centered"
            title={say("settings.signIns.empty.title")}
            description={say("settings.signIns.empty.body")}
            action={
              <RouterLink to="/machines" variant="button">
                {say("settings.signIns.empty.action")}
              </RouterLink>
            }
          />
        </UI.Panel>
      )
    : (
      <UI.Panel padding="flush">
        <SignInRows
          rows={rows}
          showMachine
          phone={phone}
          caption={say("settings.signIns.caption")}
          emptyMessage={say("settings.signIns.noMatch")}
          me={me}
          changes={changes}
          mineAction={(row) => {
            const agentKey = agentNameKey(row.agentKey);
            const agent = agentKey === null ? row.agentKey : say(agentKey);
            return (
              <AccountMenu
                label={say("settings.signIns.moreMine", { agent })}
                trigger={
                  <>
                    {say("machines.accounts.more")}
                    <UI.VisuallyHidden>
                      {say("settings.signIns.moreAboutMine", { agent })}
                    </UI.VisuallyHidden>
                  </>
                }
                items={[{
                  id: "openAccounts",
                  label: say("settings.signIns.openAccounts"),
                  disabled: false,
                }]}
                onSelect={() =>
                  void navigate({
                    to: "/machines/$machineId/accounts",
                    params: { machineId: row.workerHostId },
                    search: {},
                  })}
              />
            );
          }}
        />
      </UI.Panel>
    );

  const filters = (
    <>
      <UI.SearchField
        clearLabel={say("core.actions.clearSearch")}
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
        onChange={(event) => setFilter(event.target.value as SignInFilter)}
        options={(["all", "attention", "off"] as const).map((id) => ({
          value: id,
          label: say(`settings.signIns.filter.${id}`),
        }))}
      />
    </>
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
      <UI.SettingsContent data-testid="agent-sign-ins" variant="wide">
        <UI.PageHeader
          description={say("settings.signIns.lead")}
          flush
          title={say("settings.signIns.title")}
          variant="list"
        />
        {checking
          ? (
            <LoadingArea page>
              <UI.Panel>
                <UI.Stack
                  aria-busy="true"
                  aria-label={say("settings.signIns.loading")}
                  gap="standard"
                >
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                </UI.Stack>
              </UI.Panel>
            </LoadingArea>
          )
          : forbidden
          ? (
            <UI.Panel data-testid="agent-sign-ins-forbidden">
              <UI.EmptyState
                description={say("settings.signIns.forbidden")}
                layout="centered"
                title={say("settings.signIns.forbiddenTitle")}
                variant="filtered"
              />
            </UI.Panel>
          )
          : (
            <UI.Stack gap="standard">
              {phone
                ? <UI.Stack gap="standard">{filters}</UI.Stack>
                : <UI.Inline gap="standard">{filters}</UI.Inline>}
              {changes.failed && changes.pending === null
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
        <SignInChangeDialog changes={changes} />
      </UI.SettingsContent>
    </>
  );
}
