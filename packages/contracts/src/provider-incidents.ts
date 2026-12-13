export const PROVIDER_INCIDENT_REASONS = Object.freeze(
  [
    "rate_limited",
    "credential_invalid",
    "quota_exhausted",
    "transport_failure",
    "provider_error",
    "timeout",
    "reachable_inference_unverified",
  ] as const,
);
export type IncidentReason = typeof PROVIDER_INCIDENT_REASONS[number];

export const PROVIDER_ROUTE_HEALTHS = Object.freeze(
  ["healthy", "degraded", "open", "unverified"] as const,
);
export type ProviderRouteHealth = typeof PROVIDER_ROUTE_HEALTHS[number];

export function isProviderRouteHealth(
  value: string,
): value is ProviderRouteHealth {
  return (PROVIDER_ROUTE_HEALTHS as readonly string[]).includes(value);
}
