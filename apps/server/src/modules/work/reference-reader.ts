import type {
  GitHubReferenceTarget,
  GitHubReferenceType,
} from "@bakery/contracts/references";
import type { PgTransactionClient } from "../../platform/database.ts";
import type { AccessScope } from "../auth/application/bindings.ts";

export type RepositoryHandle = Readonly<{
  organizationId: string;
  principalId: string;
  connectionId: string;
  resourceId: string;
  externalRepositoryId: string;
  fullName: string;
}>;

export type RepositoryRefusal = "not_connected" | "repository_not_shared";

export type LocatedRepository =
  | Readonly<{ kind: "readable"; handle: RepositoryHandle }>
  | Readonly<{ kind: "no_access"; reason: RepositoryRefusal }>;

export type RepositoryScope = "organization" | "none" | AccessScope;

export type ReferenceDetail = "summary" | "content";

export type ReferenceRead =
  | Readonly<{
    kind: "read";
    type: GitHubReferenceType;
    key: string;
    title: string;
    state: string | null;
    document: string;
  }>
  | Readonly<{ kind: "no_access" | "not_found" | "unavailable" }>;

export interface ReferenceReader {
  locate(
    transaction: PgTransactionClient,
    request: Readonly<{
      organizationId: string;
      principalId: string;
      fullName: string;
      scope: RepositoryScope;
    }>,
  ): Promise<LocatedRepository>;
  read(
    handle: RepositoryHandle,
    target: GitHubReferenceTarget,
    detail: ReferenceDetail,
    signal: AbortSignal,
  ): Promise<ReferenceRead>;
}
