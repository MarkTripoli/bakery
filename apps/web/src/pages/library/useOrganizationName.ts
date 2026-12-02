import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../../api/context.tsx";
import { organizationsListQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";

export function useOrganizationName(): string | null {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const organizations = useQuery(organizationsListQueryOptions(api, scope));
  return organizations.data?.items.find((item) =>
    item.id === scope.organizationId
  )?.name ?? null;
}

export function useOrganizationInSentence(): string {
  const { translate } = useI18n();
  return useOrganizationName() ||
    translate("library.skill.scope.yourOrganization");
}
