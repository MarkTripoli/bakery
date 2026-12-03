import { useQuery } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../api/context.tsx";
import { effectiveAccessQueryOptions } from "../api/query.ts";
import * as organizationSelection from "../app/organization-selection.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useRestoreOrganizationScope } from "../app/restore-organization.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { SETTINGS_HOME } from "../shell/breadcrumb-paths.ts";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { CustomRolesPanel } from "./CustomRolesPanel.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";

/**
 * `/settings/organization/roles`. The organization's custom roles, apart from
 * the Access page that hands them out. Only an organization admin sees the
 * panel; anyone else gets a notice and no role data, and the server decides
 * who is an admin.
 */
export function OrganizationRolesPage() {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  useRestoreOrganizationScope();
  const restoring = organizationSelection.hasRemembered();
  const organizationId = scope.organizationId ??
    (restoring ? organizationSelection.remembered() : null);
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, { ...scope, organizationId }),
    retry: false,
  });
  const isAdmin = access.data?.role === "admin";
  const loading = organizationId === null ? restoring : access.isPending;
  const forbidden = !loading && organizationId !== null &&
    (access.isError || (access.data !== undefined && !isAdmin));

  const showPanel = !loading && !forbidden && organizationId !== null &&
    isAdmin;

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
            { label: translate("shell.navigation.customRoles") },
          ]}
        />
      </ShellSlot>
      <UI.SettingsContent data-testid="org-roles">
        {showPanel ? null : (
          <UI.AccessSettings
            description={translate("settings.roles.description")}
            title={translate("settings.roles.title")}
          />
        )}
        {loading
          ? (
            <LoadingArea page>
              <UI.AlertBanner
                aria-busy="true"
                tone="information"
                data-testid="org-roles-loading"
              >
                {translate("settings.roles.loading")}
              </UI.AlertBanner>
            </LoadingArea>
          )
          : null}
        {forbidden
          ? (
            <UI.AlertBanner tone="warning" data-testid="org-roles-forbidden">
              {translate("settings.roles.forbidden")}
            </UI.AlertBanner>
          )
          : null}
        {showPanel && organizationId !== null
          ? <CustomRolesPanel organizationId={organizationId} />
          : null}
      </UI.SettingsContent>
    </>
  );
}
