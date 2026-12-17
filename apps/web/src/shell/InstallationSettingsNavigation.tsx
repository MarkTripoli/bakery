import type { MouseEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ToneBadge } from "@/components/tone-badge";
import {
  type SectionNavigationItem,
  SectionNavigation,
} from "@/components/ui/section-navigation";
import { useBakeryApi } from "../api/context.tsx";
import {
  backupStatusQueryOptions,
  installationRestoreQueryOptions,
  installationUpdateStatusQueryOptions,
} from "../api/query.ts";
import { isForbiddenFailure } from "../app/async-state.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { ShellViewport } from "../app/responsive.ts";

export const INSTALLATION_INTEGRATIONS_PATH =
  "/settings/installation/integrations";

export function InstallationSettingsNavigation(
  { currentPath, onNavigate, viewport }: {
    readonly currentPath: string;
    readonly onNavigate: (
      event: MouseEvent<HTMLAnchorElement>,
      item: SectionNavigationItem,
    ) => void;
    readonly viewport: ShellViewport;
  },
) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const restore = useQuery(installationRestoreQueryOptions(api, scope)).data ??
    null;
  const updates = useQuery(installationUpdateStatusQueryOptions(api, scope));
  const updatesRefused = updates.isError &&
    isForbiddenFailure(updates.error as never);
  const backups = useQuery(backupStatusQueryOptions(api, scope));
  const backupsRefused = backups.isError &&
    isForbiddenFailure(backups.error as never);
  const resolving = updates.isLoading || backups.isLoading;
  const onPage = (href: string) =>
    currentPath === href || currentPath.startsWith(`${href}/`);
  return (
    <SectionNavigation
      surface="page"
      loading={resolving}
      loadingLabel={translate("shell.navigation.installationLoading")}
      heading={viewport === "desktop"
        ? translate("shell.navigation.installation")
        : undefined}
      currentPath={currentPath}
      label={translate("shell.navigation.installation")}
      items={[
        {
          id: "installation-settings",
          href: "/installation/settings",
          label: translate("settings.installation.title"),
        },
        ...(backupsRefused && !onPage("/installation/backups") ? [] : [{
          id: "installation-backups",
          href: "/installation/backups",
          label: translate("installation.backups.title"),
        }]),
        ...(restore === null ? [] : [{
          id: "installation-restore",
          href: "/installation/restore",
          label: (
            <span className="inline-flex items-center gap-2">
              <span>{translate("installation.restore.nav")}</span>
              {restore.releasedAt === null
                ? (
                  <ToneBadge tone="warning">
                    {translate("installation.restore.nav.held")}
                  </ToneBadge>
                )
                : null}
            </span>
          ),
        }]),
        ...(updatesRefused && !onPage("/installation/updates") ? [] : [{
          id: "installation-updates",
          href: "/installation/updates",
          label: translate("installation.updates.title"),
        }]),
        {
          id: "installation-status",
          href: "/installation/status",
          label: translate("shell.health.title"),
        },
        {
          id: "installation-monitoring",
          href: "/installation/monitoring",
          label: translate("shell.navigation.monitoring"),
        },
        {
          id: "installation-sandbox-providers",
          href: "/installation/sandbox-providers",
          label: translate("installation.sandbox.title"),
        },
        {
          id: "installation-usage",
          href: "/installation/usage",
          label: translate("installation.usage.title"),
        },
        {
          id: "installation-audit",
          href: "/installation/audit",
          label: translate("settings.audit.section"),
        },
        {
          id: "installation-integrations",
          href: INSTALLATION_INTEGRATIONS_PATH,
          label: translate("settings.integrations.section"),
        },
      ]}
      narrowMode="menu"
      variant={viewport === "desktop" ? "sidebar" : "menu"}
      onNavigate={onNavigate}
    />
  );
}
