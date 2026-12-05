export const ROUTE_STUCK_CAUSES = [
  "turns",
  "cost",
  "time",
  "missing",
  "unreadable",
  "off_path",
] as const;

export type RouteStuckCause = typeof ROUTE_STUCK_CAUSES[number];

const FAULT_CODES: Readonly<Record<RouteStuckCause, string>> = Object.freeze({
  turns: "FREEFORM_HANDOFF_CAPPED_TURNS",
  cost: "FREEFORM_HANDOFF_CAPPED_COST",
  time: "FREEFORM_HANDOFF_CAPPED_TIME",
  missing: "FREEFORM_HANDOFF_MISSING",
  unreadable: "FREEFORM_HANDOFF_UNREADABLE",
  off_path: "FREEFORM_HANDOFF_OFF_PATH",
});

export function routeStuckFaultCode(cause: RouteStuckCause): string {
  return FAULT_CODES[cause];
}

export function routeStuckCause(code: unknown): RouteStuckCause | undefined {
  return ROUTE_STUCK_CAUSES.find((cause) => FAULT_CODES[cause] === code);
}

export const UNJUDGED_LIMIT_FAULT_CODE = "FREEFORM_HANDOFF_CAPPED";

export const ROUTE_LIMIT_FAULT_CODES: readonly string[] = Object.freeze([
  UNJUDGED_LIMIT_FAULT_CODE,
  ...(["turns", "cost", "time"] as const).map(routeStuckFaultCode),
]);
