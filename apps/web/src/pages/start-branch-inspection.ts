import type { ApiFailure, BakeryApiClient } from "../api/client.ts";

export type StartBranchRefusal =
  | "branch_not_found"
  | "branch_name_invalid"
  | "branch_source_not_connected"
  | "branch_not_inspectable"
  | "source_unreadable"
  | "forbidden"
  | "failed"
  | "timeout";

export type StartBranchInspection =
  | { readonly ok: true; readonly profileId: string }
  | { readonly ok: false; readonly refusal: StartBranchRefusal };

const NAMED_REASONS: ReadonlySet<string> = new Set([
  "branch_not_found",
  "branch_name_invalid",
  "branch_source_not_connected",
  "branch_not_inspectable",
  "source_unreadable",
]);

const POLL_MS = 1_500;
const GIVE_UP_MS = 120_000;

function refusalOf(failure: ApiFailure): StartBranchRefusal {
  if (failure.kind !== "problem") return "failed";
  const { reason, code } = failure.problem;
  if (reason !== undefined && NAMED_REASONS.has(reason)) {
    return reason as StartBranchRefusal;
  }
  return code === "AUTH_FORBIDDEN" ? "forbidden" : "failed";
}

export async function inspectStartBranch(
  api: Pick<
    BakeryApiClient,
    "startRepositoryOnboarding" | "getRepositoryOnboarding"
  >,
  input: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly branch: string;
    readonly alive: () => boolean;
    readonly wait?: (ms: number) => Promise<void>;
  },
): Promise<StartBranchInspection> {
  const wait = input.wait ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = await api.startRepositoryOnboarding({
    organizationId: input.organizationId,
    repositoryId: input.repositoryId,
    branch: input.branch,
    idempotencyKey: crypto.randomUUID(),
  });
  if (!started.ok) return { ok: false, refusal: refusalOf(started.error) };
  let waited = 0;
  let current = started.data;
  while (input.alive()) {
    if (current.status === "completed") {
      return current.profileId === null
        ? { ok: false, refusal: "failed" }
        : { ok: true, profileId: current.profileId };
    }
    if (current.status === "failed" || current.status === "canceled") {
      return { ok: false, refusal: "failed" };
    }
    if (waited >= GIVE_UP_MS) return { ok: false, refusal: "timeout" };
    await wait(POLL_MS);
    waited += POLL_MS;
    const read = await api.getRepositoryOnboarding({
      organizationId: input.organizationId,
      id: current.id,
    });
    if (!read.ok) return { ok: false, refusal: refusalOf(read.error) };
    current = read.data;
  }
  return { ok: false, refusal: "failed" };
}
