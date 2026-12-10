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
      <UI.SettingsContent data-testid="org-roles" variant="wide">
        {showPanel ? null : (
          <UI.PageHeader
            description={translate("settings.roles.description")}
            flush
            title={translate("settings.roles.title")}
            variant="list"
          />
        )}
        {loading
          ? (
            <LoadingArea page>
              <UI.Panel>
                <UI.Stack
                  aria-busy="true"
                  aria-label={translate("settings.roles.loading")}
                  data-testid="org-roles-loading"
                  gap="standard"
                  role="status"
                >
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                  <UI.Skeleton shape="row" />
                </UI.Stack>
              </UI.Panel>
            </LoadingArea>
          )
          : null}
        {forbidden
          ? (
            <UI.Panel data-testid="org-roles-forbidden">
              <UI.EmptyState
                description={translate("settings.roles.forbidden")}
                layout="centered"
                title={translate("settings.roles.forbiddenTitle")}
                variant="filtered"
              />
            </UI.Panel>
          )
          : null}
        {showPanel && organizationId !== null
          ? <CustomRolesPanel organizationId={organizationId} />
          : null}
      </UI.SettingsContent>
    </>
  );
}
