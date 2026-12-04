import type {
  ArtifactResponse,
  ArtifactVersionListResponse,
  BakeryApiClient,
} from "../../api/client.ts";
import { artifactVersionsQueryOptions } from "../../api/query.ts";
import {
  protectedQueryKey,
  type ProtectedScope,
} from "../../app/query-scope.ts";

type Version = ArtifactVersionListResponse["items"][number];

export type CurrentVersion =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "failed" }>
  | Readonly<{ state: "unpublished" }>
  | Readonly<{ state: "ready"; version: Version }>;

export function currentVersionOf(
  artifact: Pick<ArtifactResponse, "id" | "currentVersionId">,
  read: Readonly<
    { data?: Readonly<{ items: readonly Version[] }>; isError: boolean }
  >,
): CurrentVersion {
  if (artifact.currentVersionId === null) return { state: "unpublished" };
  if (read.isError) return { state: "failed" };
  if (read.data === undefined) return { state: "loading" };
  const version = read.data.items.find((item) =>
    item.id === artifact.currentVersionId && item.artifactId === artifact.id
  );
  return version ? { state: "ready", version } : { state: "failed" };
}

export function currentVersionQueryOptions(
  client: Pick<BakeryApiClient, "listArtifactVersions">,
  scope: ProtectedScope,
  taskId: string,
  artifact: ArtifactResponse,
) {
  return {
    ...artifactVersionsQueryOptions(client, scope, artifact.id, { limit: 100 }),
    queryKey: protectedQueryKey(scope, "runArtifactCurrentVersion.list", {
      artifactId: artifact.id,
      taskId,
      currentVersionId: artifact.currentVersionId,
      limit: 100,
    }),
    enabled: scope.organizationId !== null && artifact.taskId === taskId,
  };
}
