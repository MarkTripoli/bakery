import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { spendSettingsQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";

export function useSpendLimited(): boolean {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const settings = useQuery(spendSettingsQueryOptions(api, scope));
  return settings.data?.enforceLimits === true;
}
