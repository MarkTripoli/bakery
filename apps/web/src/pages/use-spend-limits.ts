import { useQuery } from "@tanstack/react-query";
import { useBakeryApi } from "../api/context.tsx";
import { spendSettingsQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { type SpendLimitState, spendLimitState } from "./spend-limit-state.ts";

export function useSpendLimits(): SpendLimitState {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const settings = useQuery(spendSettingsQueryOptions(api, scope));
  return spendLimitState(settings);
}

export function useSpendLimited(): boolean {
  return useSpendLimits().limited;
}
