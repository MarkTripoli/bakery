type Read = { readonly isError: boolean; readonly isPending: boolean };

export function stoppedUsersPhase(
  organizationId: string | null,
  reads: readonly Read[],
): "unknown" | "loading" | "ready" {
  if (organizationId === null || reads.some((read) => read.isError)) {
    return "unknown";
  }
  return reads.some((read) => read.isPending) ? "loading" : "ready";
}
