import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ChevronLeftIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  DataText,
  DetailItem,
  DetailList,
  Notice,
  PageFrame,
  PageTitle,
  Panel,
} from "@/components/page-layout";
import { LoadingRows } from "@/components/states";
import { HelpTip } from "@/components/help-tip";
import { InlineRouterLink } from "@/app/router-link";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import { useBakeryApi } from "../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  organizationQueryOptions,
  pluginInstallsQueryOptions,
  pluginPackagesQueryOptions,
  pluginPagesQueryOptions,
  pluginVersionsQueryOptions,
} from "../api/query.ts";
import {
  authoringRunOf,
  capabilitiesOf,
  capabilityDifference,
  installedPlugins,
  isApprovalRefusal,
  mayChangeInstall,
  type PluginActor,
  type PluginCapability,
  type PluginVersion,
  publishedVersions,
  shortFingerprint,
  updateFailureOf,
} from "../app/plugins.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useSession } from "../app/session-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { CopyValueButton } from "./CopyValueButton.tsx";
import { OriginDialog } from "./plugins/PluginOrigin.tsx";
import { PagesItAdds } from "./plugins/PagesItAdds.tsx";
import { SavedData } from "./plugins/SavedData.tsx";
import {
  CapabilityList,
  RemoveDialog,
  RestoreDialog,
  TurnOffDialog,
  VersionChangeDialog,
} from "./plugins/PluginDialogs.tsx";
import {
  APPROVAL_CHANGED,
  type ChangeFailure,
  changeFailureOf,
  NO_STATE_COPY,
  usePluginChanges,
} from "./plugins/use-plugin-changes.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

const PLUGINS_PATH = "/settings/organization/plugins";

type Dialog =
  | { readonly kind: "off" }
  | { readonly kind: "remove" }
  | { readonly kind: "restore"; readonly version: PluginVersion }
  | {
    readonly kind: "version";
    readonly version: PluginVersion;
    readonly direction: "update" | "goBack";
  }
  | null;

/**
 * One plugin of the organization (design-ux, #76 rev 3). What it can do is a
 * read-only list taken from the version it runs: installing gave it all of it,
 * turning it off takes it away, turning it on gives it back. Updating or going
 * back shows what changes first. Removing cannot be undone.
 */
export function PluginPage({ installId }: { readonly installId: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const session = useSession();
  const { locale, timeZone, translate } = useI18n();
  useRestoreOrganizationScope();
  const phone = useShellViewport() === "phone";
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const organization = useQuery(organizationQueryOptions(api, scope));
  const packages = useQuery(pluginPackagesQueryOptions(api, scope));
  const installs = useQuery(pluginInstallsQueryOptions(api, scope));
  const pageList = useQuery(pluginPagesQueryOptions(api, scope));
  const install = installs.data?.items.find((item) => item.id === installId);
  const versionRead = useQuery({
    ...pluginVersionsQueryOptions(api, scope, install?.pluginPackageId ?? ""),
    enabled: install !== undefined && Boolean(scope.organizationId),
  });
  const versions = versionRead.data?.items ?? [];
  const changes = usePluginChanges();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [failure, setFailure] = useState<ChangeFailure | null>(null);
  const [notice, setNotice] = useState<
    "on" | { readonly restored: string; readonly when: string } | null
  >(null);
  /** The version whose "Where it came from" is open. */
  const [origin, setOrigin] = useState<PluginVersion | null>(null);
  /** Versions this page tried to move to and that did not start. */
  const [didNotStart, setDidNotStart] = useState<ReadonlySet<string>>(
    new Set(),
  );

  const actor: PluginActor = {
    role: access.data?.role ?? null,
    principalId: session.identity?.principalId ?? null,
  };
  const row = install === undefined || packages.data === undefined
    ? undefined
    : installedPlugins(
      [install],
      packages.data.items,
      new Map([[install.pluginPackageId, versions]]),
    )[0];
  const current = versions.find((item) => item.id === install?.pluginVersionId);
  const capabilities = current === undefined ? [] : capabilitiesOf(current);
  const mayChange = row === undefined ? false : mayChangeInstall(row, actor);
  const madeWithAi = current !== undefined && authoringRunOf(current) !== null;
  const mayAskForChanges = madeWithAi && row?.scope === "personal" &&
    row.ownerPrincipalId === actor.principalId;
  const date = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(
      new Date(value),
    );

  const dateTime = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(value));

  const loading = installs.isPending || packages.isPending ||
    (install !== undefined && versionRead.isPending);
  const notFound = !loading && row === undefined;
  const name = row?.name ?? "";

  const close = () => {
    setDialog(null);
    setFailure(null);
  };
  const change = async (
    work: () => Promise<unknown>,
    done: () => void,
  ) => {
    setFailure(null);
    try {
      await work();
      done();
    } catch (error) {
      setFailure(changeFailureOf(error));
      throw error;
    }
  };
  const setStatus = (status: "enabled" | "disabled" | "uninstalled") =>
    changes.update.mutateAsync({
      id: installId,
      version: row!.installVersion,
      change: { status },
    });

  const turnOn = () =>
    void change(() => setStatus("enabled"), () => setNotice("on")).catch(
      () => undefined,
    );
  const turnOff = () =>
    void change(() => setStatus("disabled"), () => {
      setNotice(null);
      close();
    }).catch(() => undefined);
  const remove = () =>
    void change(() => setStatus("uninstalled"), () => {
      close();
      void navigate({ to: PLUGINS_PATH });
    }).catch(() => undefined);
  const moveTo = (
    version: PluginVersion,
    approval?: readonly PluginCapability[],
    restore = false,
  ) =>
    void change(
      () =>
        changes.update.mutateAsync({
          id: installId,
          version: row!.installVersion,
          change: {
            versionId: version.id,
            ...(approval === undefined
              ? {}
              : { approveCapabilities: [...approval] }),
            ...(restore ? { restoreState: true } : {}),
          },
        }).then((result) => {
          // A refused version comes back as the install with the failure on it.
          const refused = updateFailureOf(result);
          if (refused?.versionId === version.id) {
            // A changed list of new permissions, or a missing copy of the data,
            // keeps the dialog open with one line; the rest is the page notice.
            throw new Error(
              isApprovalRefusal(refused.reason)
                ? APPROVAL_CHANGED
                : refused.reason === NO_STATE_COPY
                ? NO_STATE_COPY
                : "plugin_update_refused",
            );
          }
          return result;
        }),
      () => {
        setDidNotStart((previous) => {
          const next = new Set(previous);
          next.delete(version.id);
          return next;
        });
        if (restore && row?.stateCopy != null) {
          setNotice({
            restored: version.versionName,
            when: dateTime(row.stateCopy.takenAt),
          });
        }
        close();
      },
    ).catch((error) => {
      if (changeFailureOf(error) === "failed") {
        setDidNotStart((previous) => new Set(previous).add(version.id));
      }
    });

  const published = publishedVersions(versions);
  const who = row?.scope === "organization"
    ? translate("settings.plugins.remove.whoOrganization", {
      organization: organization.data?.name ?? "",
    })
    : translate("settings.plugins.remove.whoYou");
  // The failure the server remembers, or one this page just saw.
  const recorded = row?.updateFailure ?? null;
  // The permission refusals never raise a page notice (the dialog says it), and a
  // version that cannot read the saved data has its own notice below.
  const incompatible = recorded?.reason === "plugin_state_incompatible"
    ? recorded
    : null;
  const quiet = recorded !== null &&
    (isApprovalRefusal(recorded.reason) || incompatible !== null);
  const failedNext = quiet ? null : row?.updateFailure?.versionName ??
    (row?.update === undefined || row?.update === null
      ? null
      : didNotStart.has(row.update.versionId)
      ? row.update.versionName
      : null);
  const copyVersion = row?.stateCopy == null
    ? undefined
    : versions.find((item) => item.id === row.stateCopy?.versionId);
  // The version the last update tried, offered again from the notice.
  const retryVersion = row?.updateFailure === null || row === undefined
    ? undefined
    : versions.find((item) => item.id === row.updateFailure?.versionId);
  const dismissFailure = () =>
    void change(
      () =>
        changes.update.mutateAsync({
          id: installId,
          version: row!.installVersion,
          change: { dismissUpdateFailure: true },
        }),
      () => setDidNotStart(new Set()),
    ).catch(() => undefined);

  const stateBadge = row?.state === "on"
    ? {
      variant: "outline" as const,
      className: "border-success/40 text-success",
    }
    : row?.state === "notWorking"
    ? { variant: "destructive" as const, className: undefined }
    : { variant: "secondary" as const, className: undefined };
  const crumbs: readonly { readonly href?: string; readonly label: string }[] =
    [
      { href: SETTINGS_HOME, label: translate("shell.states.settingsTitle") },
      ...(name === "" ? [{ label: translate("shell.navigation.plugins") }] : [
        { href: PLUGINS_PATH, label: translate("shell.navigation.plugins") },
        { label: name },
      ]),
    ];
  const headerActions = row === undefined || !mayChange
    ? undefined
    : (
      <div className="flex flex-wrap items-center gap-2">
        {row.state === "on"
          ? (
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => {
                setFailure(null);
                setDialog({ kind: "off" });
              }}
            >
              {translate("settings.plugins.turnOff.action")}
            </Button>
          )
          : row.state === "notWorking"
          ? null
          : (
            <Button
              className="pointer-coarse:h-11"
              disabled={changes.pending}
              onClick={turnOn}
            >
              {translate("settings.plugins.action.turnOn")}
            </Button>
          )}
        {mayAskForChanges
          ? (
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() =>
                void navigate({
                  to: "/settings/organization/plugins/$installId/change",
                  params: { installId },
                })}
            >
              {translate("settings.plugins.create.askForChanges")}
            </Button>
          )
          : null}
      </div>
    );

  const cannotRead = (version: PluginVersion) =>
    row !== undefined &&
    version.id !== row.versionId &&
    row.cannotReadVersionIds.includes(version.id) &&
    row.stateCopy?.versionId !== version.id;
  const keptCopy = (version: PluginVersion) =>
    row !== undefined &&
    row.stateCopy?.versionId === version.id &&
    version.id !== row.versionId;
  const failedBadge = (version: PluginVersion) =>
    row === undefined ? null : version.id !== row.versionId &&
        row.cannotReadVersionIds.includes(version.id)
      ? (
        <Badge variant="outline" className="border-warning/40 text-warning">
          {translate("settings.plugins.versions.cannotRead")}
        </Badge>
      )
      : version.id !== row.versionId &&
          (didNotStart.has(version.id) ||
            row.updateFailure?.versionId === version.id)
      ? (
        <Badge variant="destructive">
          {translate("settings.plugins.versions.didNotStart")}
        </Badge>
      )
      : null;
  const installedBadge = (version: PluginVersion) =>
    version.id === row?.versionId
      ? (
        <Badge variant="secondary">
          {translate("settings.plugins.versions.current")}
        </Badge>
      )
      : null;
  const versionAction = (version: PluginVersion) => {
    if (row === undefined || version.id === row.versionId || !mayChange) {
      return null;
    }
    if (cannotRead(version)) return null;
    const newer = current?.publishedAt != null &&
      version.publishedAt! > current.publishedAt;
    const restoring = keptCopy(version) &&
      row.cannotReadVersionIds.includes(version.id);
    return (
      <Button
        variant={newer && !restoring ? "default" : "outline"}
        className="pointer-coarse:h-11"
        aria-label={restoring
          ? translate("settings.plugins.versions.restoreNamed", {
            version: version.versionName,
          })
          : newer
          ? translate("settings.plugins.versions.updateNamed", {
            version: version.versionName,
          })
          : translate("settings.plugins.versions.goBackNamed", {
            version: version.versionName,
          })}
        onClick={() => {
          setFailure(null);
          setDialog(
            restoring ? { kind: "restore", version } : {
              kind: "version",
              version,
              direction: newer ? "update" : "goBack",
            },
          );
        }}
      >
        {restoring
          ? translate("settings.plugins.update.cannotRead.restore")
          : newer
          ? translate("settings.plugins.versions.update")
          : translate("settings.plugins.versions.goBack")}
      </Button>
    );
  };
  const publishedLine = (version: PluginVersion) =>
    keptCopy(version)
      ? `${
        translate("settings.plugins.update.published", {
          when: date(version.publishedAt!),
        })
      } · ${
        translate("settings.plugins.versions.dataKept", {
          date: date(row!.stateCopy!.takenAt),
        })
      }`
      : cannotRead(version)
      ? translate("settings.plugins.versions.cannotRead.hint")
      : translate("settings.plugins.update.published", {
        when: date(version.publishedAt!),
      });
  const versionList = phone
    ? (
      <div
        className="flex flex-col divide-y"
        role="list"
        aria-label={translate("settings.plugins.versions.heading")}
      >
        {published.map((version) => (
          <div
            key={version.id}
            role="listitem"
            data-plugin-version={version.id}
            className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <span>{version.versionName}</span>
                {failedBadge(version)}
              </div>
              {installedBadge(version)}
            </div>
            <p className="text-xs text-muted-foreground">
              {publishedLine(version)}
            </p>
            {versionAction(version)}
          </div>
        ))}
      </div>
    )
    : (
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">
          {translate("settings.plugins.versions.heading")}
        </caption>
        <thead className="sr-only">
          <tr>
            <th scope="col" className="w-[70%]">
              {translate("settings.plugins.page.version")}
            </th>
            <th scope="col">{translate("settings.plugins.column.action")}</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {published.map((version) => (
            <tr key={version.id} data-plugin-version={version.id}>
              <td className="w-[70%] py-3 pr-4 align-middle">
                <div className="flex flex-col">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{version.versionName}</span>
                    {failedBadge(version)}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {publishedLine(version)}
                  </span>
                </div>
              </td>
              <td className="py-3 text-right align-middle">
                {installedBadge(version) ?? versionAction(version)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );

  return (
    <>
      <ShellActiveNavigation id="settings" />
      <ShellSlot name="breadcrumbs">
        <Breadcrumb aria-label={translate("shell.navigation.breadcrumb")}>
          <BreadcrumbList>
            {crumbs.map((item, index) => {
              const last = index === crumbs.length - 1;
              return (
                <BreadcrumbItem key={item.href ?? item.label}>
                  {last || item.href === undefined
                    ? (
                      <BreadcrumbPage aria-current={last ? "page" : undefined}>
                        {item.label}
                      </BreadcrumbPage>
                    )
                    : (
                      <BreadcrumbLink asChild>
                        <InlineRouterLink to={item.href}>
                          {item.label}
                        </InlineRouterLink>
                      </BreadcrumbLink>
                    )}
                  {last ? null : <BreadcrumbSeparator />}
                </BreadcrumbItem>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </ShellSlot>
      <PageFrame data-testid="plugin">
        {phone
          ? (
            <InlineRouterLink
              to={PLUGINS_PATH}
              className="inline-flex w-fit items-center gap-1 text-sm text-foreground no-underline pointer-coarse:min-h-11"
            >
              <ChevronLeftIcon aria-hidden="true" className="size-4" />
              {translate("shell.navigation.plugins")}
            </InlineRouterLink>
          )
          : null}
        {loading
          ? (
            <>
              <PageTitle
                subtitle={<Skeleton className="h-4 w-40" />}
                title={translate("shell.navigation.plugins")}
              />
              <LoadingArea page>
                <Panel>
                  <LoadingRows
                    label={translate("settings.plugins.loading")}
                    rows={3}
                  />
                </Panel>
              </LoadingArea>
            </>
          )
          : notFound
          ? (
            <>
              <PageTitle title={translate("shell.navigation.plugins")} />
              <Panel data-testid="plugin-not-found">
                <LoadFailedState
                  title={translate("settings.plugins.page.notFound")}
                  action={
                    <LoadFailedAction
                      onClick={() => void navigate({ to: PLUGINS_PATH })}
                    >
                      {translate("settings.plugins.page.back")}
                    </LoadFailedAction>
                  }
                />
              </Panel>
            </>
          )
          : row === undefined
          ? null
          : (
            <>
              <PageTitle
                actions={headerActions}
                title={row.name}
                subtitle={
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant={stateBadge.variant}
                        className={stateBadge.className}
                      >
                        {translate(
                          `settings.plugins.state.${
                            row.state === "ready" ? "off" : row.state
                          }`,
                        )}
                      </Badge>
                      <span className="text-sm text-muted-foreground">
                        {row.versionName === "" ? null : (
                          <>
                            {translate("settings.plugins.line.version", {
                              version: row.versionName,
                            })}
                            {" · "}
                          </>
                        )}
                        {row.scope === "organization"
                          ? translate("settings.plugins.scope.organization")
                          : translate("settings.plugins.scope.personal")}
                      </span>
                    </div>
                    {madeWithAi && current !== undefined
                      ? (
                        <span data-testid="plugin-made-with-ai">
                          {translate("settings.plugins.madeWithAi", {
                            date: date(current.createdAt),
                          })}
                        </span>
                      )
                      : null}
                  </div>
                }
              />

              {failedNext !== null
                ? (
                  <Notice
                    tone="error"
                    action={mayChange
                      ? (
                        <>
                          {retryVersion === undefined ? null : (
                            <Button
                              className="pointer-coarse:h-11"
                              disabled={changes.pending}
                              onClick={() => {
                                setFailure(null);
                                setDialog({
                                  kind: "version",
                                  version: retryVersion,
                                  direction: "update",
                                });
                              }}
                            >
                              {translate("settings.plugins.update.retry")}
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            className="pointer-coarse:h-11"
                            disabled={changes.pending}
                            onClick={dismissFailure}
                          >
                            {translate("settings.plugins.update.dismiss")}
                          </Button>
                        </>
                      )
                      : undefined}
                  >
                    <div className="flex flex-col gap-1">
                      <p className="font-medium">
                        {translate("settings.plugins.update.failed.title", {
                          next: failedNext,
                        })}
                      </p>
                      <p>
                        {row.versionName === ""
                          ? translate(
                            "settings.plugins.update.failed.bodyUnknown",
                            { next: failedNext },
                          )
                          : translate("settings.plugins.update.failed.body", {
                            version: row.versionName,
                            next: failedNext,
                          })}
                      </p>
                    </div>
                  </Notice>
                )
                : null}
              {incompatible === null ? null : (
                <Notice
                  tone="warning"
                  role="alert"
                  action={mayChange
                    ? (
                      <>
                        {copyVersion === undefined ||
                            row.stateCopy?.versionId !==
                              incompatible.versionId
                          ? null
                          : (
                            <Button
                              className="pointer-coarse:h-11"
                              disabled={changes.pending}
                              onClick={() => {
                                setFailure(null);
                                setDialog({
                                  kind: "restore",
                                  version: copyVersion,
                                });
                              }}
                            >
                              {translate(
                                "settings.plugins.update.cannotRead.restore",
                              )}
                            </Button>
                          )}
                        <Button
                          variant="outline"
                          className="pointer-coarse:h-11"
                          disabled={changes.pending}
                          onClick={dismissFailure}
                        >
                          {translate("settings.plugins.update.dismiss")}
                        </Button>
                      </>
                    )
                    : undefined}
                >
                  <div className="flex flex-col gap-1">
                    <p className="font-medium">
                      {translate("settings.plugins.update.cannotRead.title", {
                        next: incompatible.versionName,
                      })}
                    </p>
                    <p>
                      {row.versionName === ""
                        ? translate(
                          "settings.plugins.update.cannotRead.bodyUnknown",
                          { name },
                        )
                        : translate(
                          "settings.plugins.update.cannotRead.body",
                          { name, current: row.versionName },
                        )}
                    </p>
                  </div>
                </Notice>
              )}
              {typeof notice === "object" && notice !== null
                ? (
                  <Notice tone="success">
                    {translate("settings.plugins.restore.done", {
                      name,
                      version: notice.restored,
                      date: notice.when,
                    })}
                  </Notice>
                )
                : null}
              {notice === "on"
                ? (
                  <Notice tone="success">
                    {translate("settings.plugins.turnOn.done", { name })}
                  </Notice>
                )
                : null}
              {failure !== null && dialog === null
                ? (
                  <Notice tone="error">
                    {failure === "conflict"
                      ? translate("settings.plugins.conflict")
                      : failure === "offline"
                      ? translate("settings.plugins.offline")
                      : translate("settings.plugins.changeFailed", {
                        what: translate("settings.plugins.action.turnOn"),
                      })}
                  </Notice>
                )
                : null}

              <Panel
                data-testid="plugin-can-do"
                title={translate("settings.plugins.page.whatItCanDo")}
                action={
                  <HelpTip
                    label={translate("settings.plugins.page.whatItCanDo")}
                  >
                    {translate("settings.plugins.page.whatItCanDoHelp")}
                  </HelpTip>
                }
              >
                {row.versionName === ""
                  ? (
                    <p className="text-sm">
                      {translate("settings.plugins.page.cannotShow")}
                    </p>
                  )
                  : capabilities.length === 0
                  ? (
                    <p className="text-sm">
                      {translate("settings.plugins.page.noneAsked")}
                    </p>
                  )
                  : (
                    <>
                      <CapabilityList
                        capabilities={capabilities}
                        label={translate("settings.plugins.page.whatItCanDo")}
                      />
                      <p className="text-sm text-muted-foreground">
                        {row.state === "on"
                          ? translate("settings.plugins.page.whenOn")
                          : translate("settings.plugins.page.whenOff")}
                      </p>
                    </>
                  )}
              </Panel>

              <PagesItAdds
                installId={installId}
                on={row.state === "on"}
                pages={(pageList.data?.items ?? []).filter((page) =>
                  page.installId === installId
                )}
                phone={phone}
              />

              <SavedData installId={installId} name={name} phone={phone} />

              {current === undefined ? null : (
                <Panel
                  data-testid="plugin-about"
                  title={translate("settings.plugins.page.about")}
                >
                  <DetailList>
                    <DetailItem
                      title={translate("settings.plugins.about.version")}
                    >
                      {current.versionName}
                    </DetailItem>
                    {current.publishedAt === null ? null : (
                      <DetailItem
                        title={translate("settings.plugins.about.published")}
                      >
                        {date(current.publishedAt)}
                      </DetailItem>
                    )}
                    <DetailItem
                      title={
                        <span className="inline-flex items-center gap-1">
                          {translate("settings.plugins.about.fingerprint")}
                          <HelpTip
                            label={translate(
                              "settings.plugins.about.fingerprint",
                            )}
                          >
                            {translate(
                              "settings.plugins.about.fingerprintHelp",
                            )}
                          </HelpTip>
                        </span>
                      }
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <DataText>
                          {shortFingerprint(current.bundleDigest)}
                        </DataText>
                        <CopyValueButton
                          label={translate("settings.plugins.about.copy")}
                          value={current.bundleDigest}
                        />
                      </span>
                    </DetailItem>
                  </DetailList>
                  <p className="text-sm text-muted-foreground">
                    {translate("settings.plugins.about.checked")}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    <a
                      href="#where-it-came-from"
                      className="rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                      onClick={(event) => {
                        event.preventDefault();
                        setOrigin(current);
                      }}
                    >
                      {translate("settings.plugins.about.link")}
                    </a>
                  </p>
                </Panel>
              )}

              <Panel
                data-testid="plugin-versions"
                title={translate("settings.plugins.versions.heading")}
              >
                {versionList}
              </Panel>
              {mayChange
                ? (
                  <Panel
                    data-testid="plugin-more"
                    title={translate("settings.plugins.page.removeHeading")}
                  >
                    <p className="text-sm text-muted-foreground">
                      {translate("settings.plugins.remove.help", {
                        name: row.name,
                        who,
                      })}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="destructive"
                        className="pointer-coarse:h-11"
                        onClick={() => {
                          setFailure(null);
                          setDialog({ kind: "remove" });
                        }}
                      >
                        {translate("settings.plugins.remove.panelAction")}
                      </Button>
                    </div>
                  </Panel>
                )
                : null}
            </>
          )}
      </PageFrame>
      {row === undefined || dialog?.kind !== "off" ? null : (
        <TurnOffDialog
          name={row.name}
          count={row.versionName === "" ? null : capabilities.length}
          pending={changes.update.isPending}
          failure={failure}
          onCancel={close}
          onConfirm={turnOff}
        />
      )}
      {row === undefined || dialog?.kind !== "remove" ? null : (
        <RemoveDialog
          name={row.name}
          who={who}
          pending={changes.update.isPending}
          failure={failure}
          onCancel={close}
          onConfirm={remove}
        />
      )}
      {row === undefined || dialog?.kind !== "version"
        ? null
        : (
          <VersionChangeDialog
            kind={dialog.direction}
            name={row.name}
            from={current}
            to={dialog.version}
            pending={changes.update.isPending}
            failure={failure}
            onCancel={close}
            onConfirm={(approval) => moveTo(dialog.version, approval)}
            onShowOrigin={() => setOrigin(dialog.version)}
          />
        )}
      {row === undefined || dialog?.kind !== "restore" ||
          row.stateCopy === null
        ? null
        : (
          <RestoreDialog
            name={row.name}
            to={dialog.version}
            from={current}
            copy={row.stateCopy}
            added={capabilityDifference(
              current === undefined ? [] : capabilitiesOf(current),
              capabilitiesOf(dialog.version),
            ).added}
            pending={changes.update.isPending}
            failure={failure}
            onCancel={close}
            onConfirm={(approval) => moveTo(dialog.version, approval, true)}
          />
        )}
      {origin === null || row === undefined ? null : (
        <OriginDialog
          version={origin}
          installedOn={origin.id === row.versionId}
          onClose={() => setOrigin(null)}
        />
      )}
    </>
  );
}
