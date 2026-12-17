import { useQuery } from "@tanstack/react-query";
import { PageCrumbs, Panel } from "@/components/page-layout";
import { NothingHereState } from "@/components/states";
import { PageHeader, SettingsContent } from "@/components/ui/page-header";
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
import { LoadingRows } from "../shell/loading-rows.tsx";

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
        <PageCrumbs
          label={translate("shell.navigation.breadcrumb")}
          items={[
            {
              href: SETTINGS_HOME,
              label: translate("shell.states.settingsTitle"),
            },
            { label: translate("shell.navigation.customRoles") },
          ]}
        />
      </ShellSlot>
      <SettingsContent data-testid="org-roles" variant="wide">
        {showPanel ? null : (
          <PageHeader
            description={translate("settings.roles.description")}
            flush
            title={translate("settings.roles.title")}
            variant="list"
          />
        )}
        {loading
          ? (
            <LoadingArea page>
              <Panel>
                <LoadingRows
                  data-testid="org-roles-loading"
                  label={translate("settings.roles.loading")}
                  rows={3}
                />
              </Panel>
            </LoadingArea>
          )
          : null}
        {forbidden
          ? (
            <Panel data-testid="org-roles-forbidden">
              <NothingHereState
                description={translate("settings.roles.forbidden")}
                size="panel"
                title={translate("settings.roles.forbiddenTitle")}
              />
            </Panel>
          )
          : null}
        {showPanel && organizationId !== null
          ? <CustomRolesPanel organizationId={organizationId} />
          : null}
      </SettingsContent>
    </>
  );
}
