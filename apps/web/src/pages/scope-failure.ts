import type { OrganizationScopeRestore } from "../app/restore-organization.ts";

export function scopeFailureState(
  scope: { readonly organizationId: string | null },
  restore: OrganizationScopeRestore,
): "forbidden" | "offline" | "error" | null {
  if (scope.organizationId !== null || restore.failure === null) return null;
  const failure = restore.failure as {
    kind?: string;
    problem?: { status?: number };
  };
  if (failure.kind === "problem" && failure.problem?.status === 403) {
    return "forbidden";
  }
  return failure.kind === "network" ? "offline" : "error";
}
