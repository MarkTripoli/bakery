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

export type ProviderRouteHealth =
  | "healthy"
  | "degraded"
  | "open"
  | "unverified";
