import type {
  GitHubReferenceTarget,
  GitHubReferenceType,
  TrackerReferenceTarget,
  TrackerReferenceType,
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
    type: GitHubReferenceType | TrackerReferenceType;
    key: string;
    title: string;
    state: string | null;
    href?: string | null;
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

export type TrackerProvider = "linear" | "jira";

export type TrackerHandle = Readonly<{
  provider: TrackerProvider;
  organizationId: string;
  principalId: string;
  connectionId: string;
  site?: string;
}>;

export type LocatedTracker =
  | Readonly<{ kind: "readable"; handle: TrackerHandle }>
  | Readonly<{ kind: "no_access"; reason: "not_connected" }>;

export type TrackerIssueHit = Readonly<{
  type: TrackerReferenceType;
  key: string;
  title: string;
  state: string | null;
  href: string | null;
}>;

export interface TrackerReader {
  search(
    handle: TrackerHandle,
    request: Readonly<{ text: string; limit: number }>,
    signal: AbortSignal,
  ): Promise<readonly TrackerIssueHit[]>;
  locate(
    transaction: PgTransactionClient,
    request: Readonly<{ organizationId: string; principalId: string }>,
  ): Promise<LocatedTracker>;
  read(
    handle: TrackerHandle,
    target: TrackerReferenceTarget,
    detail: ReferenceDetail,
    signal: AbortSignal,
  ): Promise<ReferenceRead>;
}

export type TrackerReaders = Readonly<Record<TrackerProvider, TrackerReader>>;
