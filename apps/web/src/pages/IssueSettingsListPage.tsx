import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice, PageFrame, PageTitle } from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { useBakeryApi } from "../api/context.tsx";
import {
  connectionRepositoriesQueryOptions,
  effectiveAccessQueryOptions,
  projectRepositoriesQueryOptions,
  ticketSourcesAllQueryOptions,
} from "../api/query.ts";
import { useConnectivity } from "../app/connectivity.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { IssueSourceNotConnectedState } from "@/components/issue-source-not-connected";
import { sourceRows } from "./issue-sources.ts";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import {
  badgeOf,
  formOf,
  readAgeOf,
  type SourceBadge,
} from "./issues/settings-model.ts";
import { LoadFailed, LoadingArea } from "../shell/offline-read.tsx";

const BADGE_VARIANT: Record<
  SourceBadge,
  "secondary" | "outline" | "destructive"
> = {
  working: "secondary",
  trouble: "outline",
  reconnecting: "destructive",
  notReadYet: "outline",
};

export function IssueSettingsListPage() {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const offline = useConnectivity() === "offline";
  const repositories = useQuery(projectRepositoriesQueryOptions(api, scope));
  const connection = useQuery(
    connectionRepositoriesQueryOptions(api, scope, true),
  );
  const sources = useQuery(ticketSourcesAllQueryOptions(api, scope, true));
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const isAdmin = access.data?.role === "admin";
  const notAdmin = access.isSuccess && !isAdmin;
  const notConnected = connection.isSuccess &&
    connection.data.connections.length === 0;

  const rows = useMemo(
    () =>
      sourceRows(
        repositories.data?.items ?? [],
        connection.data?.resources ?? [],
        sources.data ?? [],
      ),
    [repositories.data, connection.data, sources.data],
  );
  const now = Date.now();
  const loading = repositories.isPending || sources.isPending ||
    connection.isPending;
  const failed = repositories.isError || sources.isError || connection.isError;
  const refuses = useAccessRefusal();
  const refused = [repositories, sources, connection, access].some((read) =>
    read.isError && refuses(read.error)
  );

  return (
    <PageFrame data-testid="issue-settings-list">
      <PageTitle
        title={translate("issues.settings.title")}
        subtitle={translate("issues.settings.description")}
      />
      {notAdmin && !refused && !notConnected
        ? (
          <Notice tone="information">
            {translate("issues.settings.adminOnly")}
          </Notice>
        )
        : null}
      {refused
        ? <NoAccess page={translate("issues.settings.title")} />
        : loading
        ? (
          <LoadingArea page>
            <Skeleton className="h-9 w-full" data-shape="row" />
          </LoadingArea>
        )
        : failed
        ? (
          <LoadFailed
            error={repositories.error ?? sources.error ?? connection.error}
            title={translate("issues.settings.error.title")}
            description={translate("issues.settings.error.description")}
            action={
              <Button
                className="pointer-coarse:h-11"
                onClick={() => {
                  void repositories.refetch();
                  void sources.refetch();
                  void connection.refetch();
                }}
                type="button"
                variant="outline"
              >
                {translate("issues.settings.error.retry")}
              </Button>
            }
          />
        )
        : notConnected
        ? (
          <IssueSourceNotConnectedState
            data-testid="issue-settings-not-connected"
            isAdmin={isAdmin}
            onConnect={() =>
              void navigate({ to: "/settings/organization/integrations" })}
          />
        )
        : rows.length === 0
        ? (
          <NothingHereState
            title={translate("issues.settings.empty.title")}
            description={translate("issues.settings.empty.description")}
            action={isAdmin
              ? {
                label: translate("issues.settings.empty.open"),
                onClick: () =>
                  void navigate({
                    to: "/settings/organization/integrations",
                  }),
              }
              : undefined}
          />
        )
        : (
          <ul
            className="m-0 flex list-none flex-col divide-y rounded-lg border p-0"
            data-testid="issue-settings-rows"
          >
            {rows.map((row) => {
              const form = formOf(row.source);
              const badge = badgeOf(row.source);
              const age = readAgeOf(row.source, now);
              const name = `${row.repository.owner}/${row.repository.name}`;
              return (
                <li
                  className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between"
                  data-testid="issue-settings-row"
                  key={row.repository.id}
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-sm font-medium break-words">
                      {name}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {form.enabled
                        ? translate("issues.settings.row.taking", {
                          label: form.start,
                          automatic: translate(
                            form.automatic
                              ? "issues.settings.row.automatic"
                              : "issues.settings.row.manual",
                          ),
                        })
                        : translate("issues.settings.row.notTaking")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={BADGE_VARIANT[badge]}>
                      {translate(`issues.settings.badge.${badge}` as never)}
                    </Badge>
                    {age === null
                      ? null
                      : (
                        <span className="text-sm text-muted-foreground">
                          {age === "now"
                            ? translate("issues.settings.read.now")
                            : translate(
                              `issues.settings.read.${age.unit}` as never,
                              { count: age.count },
                            )}
                        </span>
                      )}
                    <Button
                      className="pointer-coarse:h-11"
                      disabled={offline}
                      onClick={() => {
                        if (row.source === null) {
                          void navigate({
                            to: "/tasks/issues",
                            search: { choose: true },
                          });
                          return;
                        }
                        void navigate({
                          to: "/tasks/issues/settings/$sourceId",
                          params: { sourceId: row.source.id },
                        });
                      }}
                      type="button"
                      variant={row.source === null ? "default" : "outline"}
                    >
                      {translate(
                        row.source === null
                          ? "issues.settings.row.setUp"
                          : "issues.settings.row.open",
                      )}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </PageFrame>
  );
}
