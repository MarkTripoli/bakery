import { useQuery } from "@tanstack/react-query";
import type {
  WorkflowDefinitionResponse,
  WorkflowVersionResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import { libraryWorkflowsQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";

export type LibraryListing =
  | { readonly kind: "listed" }
  | { readonly kind: "unknown" }
  | { readonly kind: "unsaved"; readonly published: boolean }
  | {
    readonly kind: "saved" | "earlier";
    readonly copy: WorkflowDefinitionResponse;
  };

export function useLibraryListing(
  workflow: WorkflowDefinitionResponse | undefined,
  versions: readonly WorkflowVersionResponse[] | undefined,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const unlisted = workflow?.visibility === "unlisted";
  const library = useQuery({
    ...libraryWorkflowsQueryOptions(api, scope),
    enabled: unlisted && Boolean(scope.organizationId),
  });
  const published = (versions ?? [])
    .filter((item) => item.status === "published")
    .sort((a, b) => b.revision - a.revision);
  const newest = published[0];
  const copyOf = (versionId: string) =>
    library.data?.items.find((item) =>
      item.origin?.sourceWorkflowId === workflow?.id &&
      item.origin?.sourceVersionId === versionId
    );

  const listing = ((): LibraryListing => {
    if (!unlisted) return { kind: "listed" };
    if (library.data === undefined || versions === undefined) {
      return { kind: "unknown" };
    }
    for (const version of published) {
      const copy = copyOf(version.id);
      if (copy === undefined) continue;
      return { kind: version === newest ? "saved" : "earlier", copy };
    }
    return library.data.truncated
      ? { kind: "unknown" }
      : { kind: "unsaved", published: newest !== undefined };
  })();

  return {
    listing,
    savable: unlisted && !library.isPending && listing.kind !== "saved"
      ? newest
      : undefined,
    takenSlugs: new Set((library.data?.items ?? []).map((item) => item.slug)),
  };
}
