import type { ApiFailure, BakeryApiClient, RunCreate } from "../api/client.ts";

export const REPOSITORY_PROFILE_MISMATCH = "repository_profile_mismatch";

export type CurrentProfileApi = Pick<BakeryApiClient, "getRepository">;

export type StaleProfileRefusal = Readonly<{
  organizationId: string;
  repositoryId: string | null;
  run: RunCreate;
  failure: ApiFailure;
}>;

export function refusedForStaleProfile(failure: ApiFailure): boolean {
  return failure.kind === "problem" &&
    failure.problem.code === "STATE_CONFLICT" &&
    failure.problem.reason === REPOSITORY_PROFILE_MISMATCH;
}

export async function runOnCurrentProfile(
  api: CurrentProfileApi,
  refusal: StaleProfileRefusal,
): Promise<RunCreate | null> {
  const staleProfileId = refusal.run.repositoryProfileId;
  if (
    !refusedForStaleProfile(refusal.failure) ||
    typeof staleProfileId !== "string" || refusal.repositoryId === null
  ) {
    return null;
  }
  const repository = await api.getRepository({
    organizationId: refusal.organizationId,
    id: refusal.repositoryId,
  });
  if (!repository.ok) return null;
  const currentProfileId = repository.data.activeProfileId;
  if (
    currentProfileId === null ||
    currentProfileId.toLowerCase() === staleProfileId.toLowerCase()
  ) {
    return null;
  }
  return { ...refusal.run, repositoryProfileId: currentProfileId };
}
