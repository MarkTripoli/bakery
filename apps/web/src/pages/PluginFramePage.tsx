import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpTip } from "@/components/help-tip";
import { Notice } from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { LoadFailedState } from "@/components/load-failed";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  pluginInstallsQueryOptions,
  pluginPackagesQueryOptions,
  pluginPageQueryOptions,
  pluginVersionsQueryOptions,
} from "../api/query.ts";
import { installedPlugins, mayChangeInstall } from "../app/plugins.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useSession } from "../app/session-context.tsx";
import { useTheme } from "../app/theme.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../shell/shell-slots.tsx";
import { pluginPageDocumentUrl } from "./plugins/page-url.ts";
import { LoadFailed, LoadingArea, useOffline } from "../shell/offline-read.tsx";

const PLUGINS_PATH = "/settings/organization/plugins";

export function PluginFramePage(
  { installId, pageId }: {
    readonly installId: string;
    readonly pageId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const session = useSession();
  const { direction, locale, translate } = useI18n();
  const { resolvedTheme } = useTheme();
  useRestoreOrganizationScope();
  const areaOffline = useOffline();
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const packages = useQuery(pluginPackagesQueryOptions(api, scope));
  const installs = useQuery(pluginInstallsQueryOptions(api, scope));
  const install = installs.data?.items.find((item) => item.id === installId);
  const versions = useQuery({
    ...pluginVersionsQueryOptions(api, scope, install?.pluginPackageId ?? ""),
    enabled: install !== undefined && Boolean(scope.organizationId),
  });
  const read = useQuery({
    ...pluginPageQueryOptions(api, scope, installId, pageId),
    refetchOnWindowFocus: true,
  });
  const [reloads, setReloads] = useState(0);
  const [online, setOnline] = useState(globalThis.navigator?.onLine ?? true);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    globalThis.addEventListener("online", on);
    globalThis.addEventListener("offline", off);
    return () => {
      globalThis.removeEventListener("online", on);
      globalThis.removeEventListener("offline", off);
    };
  }, []);

  const row = install === undefined || packages.data === undefined
    ? undefined
    : installedPlugins(
      [install],
      packages.data.items,
      new Map([[install.pluginPackageId, versions.data?.items ?? []]]),
    )[0];
  const mayManage = row === undefined ? false : mayChangeInstall(row, {
    role: access.data?.role ?? null,
    principalId: session.identity?.principalId ?? null,
  });
  const name = row?.name ?? "";
  const title = read.data?.title ?? (name === "" ? pageId : name);
  const opened = useRef<string | null>(null);
  if (
    opened.current === null && row !== undefined &&
    versions.data !== undefined && row.versionName !== ""
  ) {
    opened.current = row.versionName;
  }
  const updatedTo = row !== undefined && opened.current !== null &&
      versions.data !== undefined &&
      row.versionName !== opened.current
    ? row.versionName
    : null;

  const loading = read.isPending || installs.isPending || packages.isPending;
  const reason = read.data?.status === "refused" ? read.data.reason : null;
  const manage = mayManage && install !== undefined
    ? (
      <Button
        className="pointer-coarse:h-11"
        onClick={() => void navigate({ to: `${PLUGINS_PATH}/${installId}` })}
        variant="outline"
      >
        {translate("settings.plugins.frame.manage")}
      </Button>
    )
    : null;

  const body = loading
    ? (
      <LoadingArea page>
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-sm text-muted-foreground" role="status">
            {translate("settings.plugins.frame.loading", { title })}
          </p>
          <Skeleton className="h-9 w-full" />
        </div>
      </LoadingArea>
    )
    : read.isError
    ? (
      <LoadFailed
        error={read.error}
        action={
          <Button
            className="pointer-coarse:h-11"
            onClick={() => void read.refetch()}
          >
            {translate("settings.plugins.frame.failed.retry")}
          </Button>
        }
        description={
          <>
            <span className="block">
              {translate("settings.plugins.frame.failed.body")}
            </span>
            <span className="block text-muted-foreground">
              {row === undefined || row.versionName === ""
                ? translate("settings.plugins.frame.failed.detailUnknown", {
                  page: pageId,
                })
                : translate("settings.plugins.frame.failed.detail", {
                  page: pageId,
                  version: row.versionName,
                })}
            </span>
          </>
        }
        title={translate("settings.plugins.frame.failed.title")}
      />
    )
    : reason === "off"
    ? (
      <Empty data-state="empty" className="gap-4 p-8 font-sans text-foreground">
        <EmptyHeader>
          <h2 className="text-lg font-medium tracking-tight text-foreground">
            {translate("settings.plugins.frame.off.title", { name })}
          </h2>
          <EmptyDescription>
            {translate("settings.plugins.frame.off.body")}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {manage ?? (
            <p className="text-sm text-muted-foreground">
              {translate("settings.plugins.frame.off.ask")}
            </p>
          )}
        </EmptyContent>
      </Empty>
    )
    : reason === "no_access" || reason === "not_granted"
    ? (
      <LoadFailedState
        scene="forbidden"
        title={translate("settings.plugins.frame.noAccess.title")}
      />
    )
    : reason !== null || read.data === undefined
    ? (
      <NothingHereState
        action={{
          label: translate("settings.plugins.frame.gone.back"),
          onClick: () => void navigate({ to: "/" }),
        }}
        description={translate("settings.plugins.frame.gone.body")}
        title={translate("settings.plugins.frame.gone.title")}
      />
    )
    : scope.organizationId
    ? (
      <iframe
        key={reloads}
        className="block h-full min-h-[70dvh] w-full border-0 bg-card"
        data-slot="sealed-frame"
        referrerPolicy="no-referrer"
        sandbox="allow-scripts"
        src={pluginPageDocumentUrl(installId, pageId, scope.organizationId, {
          theme: resolvedTheme === "dark" ? "dark" : "light",
          locale,
          dir: direction,
        })}
        title={translate("settings.plugins.frame.title", { title, name })}
      />
    )
    : null;

  const framed = !loading && !read.isError && reason === null &&
    read.data !== undefined && scope.organizationId !== null;

  return (
    <>
      <ShellActiveNavigation id={`plugin-${installId}-${pageId}`} />
      <div
        className="flex min-w-0 flex-col gap-4"
        data-testid="plugin-frame-page"
      >
        <div
          className="flex flex-wrap items-start justify-between gap-3"
          data-touch-targets="coarse"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="m-0 text-2xl font-semibold tracking-tight break-words">
                {title}
              </h1>
              {row?.scope === "personal"
                ? (
                  <Badge variant="secondary">
                    {translate("settings.plugins.frame.private")}
                  </Badge>
                )
                : null}
              {reason === "off"
                ? (
                  <Badge variant="secondary">
                    {translate("settings.plugins.frame.off.badge")}
                  </Badge>
                )
                : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm text-muted-foreground">
                {row === undefined || row.versionName === ""
                  ? translate("settings.plugins.frame.providedUnknown", {
                    name,
                  })
                  : translate("settings.plugins.frame.provided", {
                    name,
                    version: row.versionName,
                  })}
              </p>
              <HelpTip label={translate("settings.plugins.frame.helpLabel")}>
                {translate("settings.plugins.frame.help")}
              </HelpTip>
            </div>
          </div>
          {framed
            ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  className="pointer-coarse:h-11"
                  disabled={!online}
                  onClick={() => {
                    setReloads((count) => count + 1);
                    void read.refetch();
                  }}
                  variant="outline"
                >
                  {translate("settings.plugins.frame.reload")}
                </Button>
                {manage}
              </div>
            )
            : null}
        </div>
        {!online && !(loading && areaOffline)
          ? (
            <p className="text-sm text-muted-foreground" role="status">
              {translate("settings.plugins.frame.offline")}
            </p>
          )
          : null}
        {updatedTo !== null && row !== undefined
          ? (
            <Notice
              action={
                <Button
                  className="pointer-coarse:h-11"
                  onClick={() => {
                    opened.current = row.versionName;
                    setReloads((count) => count + 1);
                  }}
                  variant="outline"
                >
                  {translate("settings.plugins.frame.reload")}
                </Button>
              }
              role="status"
              tone="information"
            >
              {translate("settings.plugins.frame.updated", {
                name,
                next: updatedTo,
                current: opened.current ?? "",
              })}
            </Notice>
          )
          : null}
        {body}
      </div>
    </>
  );
}
