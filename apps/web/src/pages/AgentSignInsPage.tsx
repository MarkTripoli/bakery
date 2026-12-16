import type { MessageArguments, MessageKey } from "@bakery/i18n";
import { Combobox, PageHeader, SearchField, SettingsContent } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { SkillCrumbs, SkillPanel } from "@/components/skills/skill-layout";
import { LoadFailedState, NothingHereState } from "@/components/states";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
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
      <SkillPanel>
        <LoadFailedState
          action={{
            label: say("machines.accounts.retry"),
            onClick: () => void list.refetch(),
          }}
          size="panel"
          title={say("settings.signIns.loadFailed")}
        />
      </SkillPanel>
    )
    : list.isPending
    ? (
      <LoadingArea page>
        <SkillPanel>
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-full motion-reduce:animate-none" />
            <Skeleton className="h-9 w-full motion-reduce:animate-none" />
            <Skeleton className="h-9 w-full motion-reduce:animate-none" />
          </div>
        </SkillPanel>
      </LoadingArea>
    )
    : rows.length === 0
    ? filtering
      ? (
        <SkillPanel>
          <NothingHereState
            action={{
              label: say("settings.signIns.clear"),
              onClick: () => {
                setSearch("");
                setFilter("all");
              },
            }}
            size="panel"
            title={say("settings.signIns.noMatch")}
          />
        </SkillPanel>
      )
      : (
        <SkillPanel>
          <Empty
            className="gap-3 p-6 font-sans text-foreground md:p-6"
            data-state="empty"
          >
            <EmptyHeader>
              <EmptyTitle>{say("settings.signIns.empty.title")}</EmptyTitle>
              <EmptyDescription>
                {say("settings.signIns.empty.body")}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <RouterLink to="/machines" variant="button">
                {say("settings.signIns.empty.action")}
              </RouterLink>
            </EmptyContent>
          </Empty>
        </SkillPanel>
      )
    : (
      <Card className="gap-0 py-0">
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
                    <span className="sr-only">
                      {say("settings.signIns.moreAboutMine", { agent })}
                    </span>
                  </>
                }
                items={[{
                  id: "openAccounts",
                  label: say("settings.signIns.openAccounts"),
                  disabled: false,
                  href: `/machines/${row.workerHostId}/accounts`,
                }]}
                onSelect={() => undefined}
              />
            );
          }}
        />
      </Card>
    );

  const filters = (
    <>
      <SearchField
        clearLabel={say("core.actions.clearSearch")}
        id="agent-sign-ins-search"
        name="agent-sign-ins-search"
        aria-label={say("settings.signIns.search")}
        placeholder={say("settings.signIns.searchPlaceholder")}
        maxLength={200}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <Combobox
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
      <Button
        className="self-start"
        variant="outline"
        disabled={list.isFetchingNextPage}
        onClick={() => void list.fetchNextPage()}
      >
        {say("settings.signIns.more")}
      </Button>
    )
    : null;

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <SkillCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            { label: translate("shell.navigation.agentSignIns") },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="agent-sign-ins" variant="wide">
        <PageHeader
          description={say("settings.signIns.lead")}
          flush
          title={say("settings.signIns.title")}
          variant="list"
        />
        {checking
          ? (
            <LoadingArea page>
              <SkillPanel>
                <div
                  aria-busy="true"
                  aria-label={say("settings.signIns.loading")}
                  className="flex flex-col gap-4"
                >
                  <Skeleton className="h-9 w-full motion-reduce:animate-none" />
                  <Skeleton className="h-9 w-full motion-reduce:animate-none" />
                  <Skeleton className="h-9 w-full motion-reduce:animate-none" />
                </div>
              </SkillPanel>
            </LoadingArea>
          )
          : forbidden
          ? (
            <SkillPanel data-testid="agent-sign-ins-forbidden">
              <NothingHereState
                description={say("settings.signIns.forbidden")}
                size="panel"
                title={say("settings.signIns.forbiddenTitle")}
              />
            </SkillPanel>
          )
          : (
            <div className="flex flex-col gap-4">
              {phone
                ? <div className="flex flex-col gap-4">{filters}</div>
                : (
                  <div className="flex flex-wrap items-center gap-4">
                    {filters}
                  </div>
                )}
              {changes.failed && changes.pending === null
                ? (
                  <ArtifactNotice tone="error">
                    {say("settings.signIns.actionFailed")}
                  </ArtifactNotice>
                )
                : null}
              {body}
              {loadMore}
            </div>
          )}
        <SignInChangeDialog changes={changes} />
      </SettingsContent>
    </>
  );
}
