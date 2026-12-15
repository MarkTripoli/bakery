export type WorkflowOffer = "loading" | "failed" | "none" | "some";

export function workflowOffer(
  read: Readonly<{ failed: boolean; count: number | undefined }>,
): WorkflowOffer {
  if (read.count !== undefined) return read.count === 0 ? "none" : "some";
  return read.failed ? "failed" : "loading";
}

export function composerOpensOn(
  visit: Readonly<{
    askedToStart: boolean;
    arrivedToReply: boolean;
    offer: WorkflowOffer;
  }>,
): "run" | "message" {
  if (visit.askedToStart) return "run";
  if (visit.arrivedToReply) return "message";
  return visit.offer === "loading" || visit.offer === "some"
    ? "run"
    : "message";
}
