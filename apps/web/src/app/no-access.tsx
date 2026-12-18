import { useQuery } from "@tanstack/react-query";
import { NoAccessLine, NoAccessState } from "@/components/states";
import { PageNoAccess } from "@/components/ui/list-state";
import { useBakeryApi } from "../api/context.tsx";
import { organizationsListQueryOptions } from "../api/query.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { failureStatus, isForbiddenFailure } from "./async-state.ts";
import { useProtectedScope } from "./query-scope-context.tsx";

const NOT_FOUND = 404;

export function useGuestRole(): boolean {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizations = useQuery(organizationsListQueryOptions(api, scope));
  return organizations.data?.items.some((item) =>
    item.id === scope.organizationId && item.role === "guest"
  ) ?? false;
}

export function useAccessRefusal(): (error: unknown) => boolean {
  const guest = useGuestRole();
  return (error) =>
    isForbiddenFailure(error) || (guest && failureStatus(error) === NOT_FOUND);
}

export function OutputsNoAccess() {
  const { translate } = useI18n();
  return (
    <NoAccessLine data-testid="outputs-no-access">
      {translate("tasks.outputs.noAccess")}
    </NoAccessLine>
  );
}

export function NoAccess({ page }: { readonly page: string }) {
  const { translate } = useI18n();
  return (
    <NoAccessState
      data-testid="no-access"
      title={translate("shell.states.noAccessTitle", { page })}
      description={translate("shell.states.noAccessDescription")}
    />
  );
}

export function ListNoAccess({ page }: { readonly page: string }) {
  const { translate } = useI18n();
  return (
    <PageNoAccess
      body={translate("shell.states.noAccessDescription")}
      title={translate("shell.states.noAccessTitle", { page })}
    />
  );
}
