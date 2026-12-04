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
      <UI.InlineNotice tone="error">
        {say("settings.signIns.loadFailed")}{" "}
        <UI.Button variant="secondary" onClick={() => void list.refetch()}>
          {say("machines.accounts.retry")}
        </UI.Button>
      </UI.InlineNotice>
    )
    : list.isPending
    ? (
      <LoadingArea page>
        <UI.Stack gap="compact">
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
        </UI.Stack>
      </LoadingArea>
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
    : (
      <SignInRows
        rows={rows}
        showMachine
        phone={phone}
        caption={say("settings.signIns.caption")}
        emptyMessage={say("settings.signIns.noMatch")}
        me={me}
        changes={changes}
        mineAction={(row) => (
          <Link
            to="/machines/$machineId/accounts"
            params={{ machineId: row.workerHostId }}
            search={{}}
          >
            {say("settings.signIns.openAccounts")}
          </Link>
        )}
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
              <LoadingArea page>
                <UI.AlertBanner tone="information">
                  {say("settings.signIns.loading")}
                </UI.AlertBanner>
              </LoadingArea>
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
        </UI.AccessSettings>
        <SignInChangeDialog changes={changes} />
      </UI.SettingsContent>
    </>
  );
}
