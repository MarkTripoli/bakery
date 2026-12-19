export function latestFailedStep<Item extends { status: string }>(
  steps: readonly Item[],
): Item | undefined {
  return [...steps].reverse().find((step) => step.status === "failed");
}
