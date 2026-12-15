import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineLink } from "@/components/ui/inline-link";
import { Label } from "@/components/ui/label";
import {
  type ArtifactCommentComposerModel,
  ArtifactDiscussionView,
} from "./ArtifactDiscussionView.tsx";
import type {
  ArtifactCommentResponse,
  ArtifactResponse,
} from "../api/client.ts";
import { useBakeryApi } from "../api/context.tsx";
import {
  artifactCommentsQueryOptions,
  effectiveAccessQueryOptions,
  userProfileQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { ArtifactAnchorDescription } from "./ArtifactCommentAnchor.tsx";
import { ArtifactCommentEditor } from "./ArtifactCommentEditor.tsx";
import { initialsOf } from "./author-name.ts";

export function ArtifactCommentThread(
  {
    root,
    artifact,
    viewVersionId,
    selected,
    selectable = true,
    shared = false,
    busy,
    onSelect,
    onReply,
    onResolve,
    onUpdated,
    composer,
  }: {
    readonly composer?: ArtifactCommentComposerModel;
    readonly root: ArtifactCommentResponse;
    readonly artifact: ArtifactResponse;
    readonly viewVersionId: string;
    readonly selected: boolean;
    readonly selectable?: boolean;
    readonly shared?: boolean;
    readonly busy: boolean;
    readonly onSelect: (value: boolean) => void;
    readonly onReply: () => void;
    readonly onResolve: () => void;
    readonly onUpdated: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate: t, locale, timeZone } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const authorOf = (name: string | null | undefined) =>
    name ?? t("artifact.author.unknown");
  const profile = useQuery(userProfileQueryOptions(api, scope));
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(iso));
  const canEdit = (comment: ArtifactCommentResponse) =>
    !comment.deletedAt &&
    ((!profile.isError && profile.data?.principalId === comment.authorId) ||
      (!access.isError && access.data?.role === "admin"));
  const options = artifactCommentsQueryOptions(
    api,
    scope,
    root.artifactVersionId,
    { rootId: root.id, viewVersionId },
  );
  const replies = useInfiniteQuery({
    queryKey: [...options.queryKey, "pages"],
    initialPageParam: undefined as string | undefined,
    enabled: expanded && scope.organizationId !== null,
    retry: false,
    queryFn: async ({ pageParam, signal }) => {
      if (!scope.organizationId) throw new Error("ORGANIZATION_REQUIRED");
      const result = await api.listArtifactComments({
        organizationId: scope.organizationId,
        versionId: root.artifactVersionId,
        rootId: root.id,
        viewVersionId,
        cursor: pageParam,
        signal,
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  useEffect(() => {
    if (expanded) void replies.refetch();
  }, [expanded, root.version, replies.refetch]);
  return (
    <div
      className="flex flex-col gap-2"
      id={`comment-${root.id}`}
      tabIndex={-1}
    >
      <ArtifactDiscussionView
        composer={composer}
        title={t("artifact.comments.discussion")}
        author={authorOf(root.authorName)}
        initials={initialsOf(authorOf(root.authorName))}
        timestamp={when(root.createdAt)}
        body={root.deletedAt ? t("artifact.comments.deleted") : root.body}
        location={root.artifactVersionId !== viewVersionId
          ? t("artifact.comments.fromRevision")
          : ""}
        state={root.deletedAt
          ? "deleted"
          : root.placement?.status === "outdated"
          ? "outdated"
          : root.status === "resolved"
          ? "resolved"
          : "open"}
        notice={root.placement?.status === "outdated"
          ? t("artifact.comments.outdated")
          : t(
            root.status === "resolved"
              ? "artifact.comments.resolved"
              : "artifact.comments.open",
          )}
        replies={expanded && !replies.isError
          ? (replies.data?.pages.flatMap((page) => page.items) ?? []).map((
            item,
          ) => ({
            id: item.id,
            author: authorOf(item.authorName),
            body: (
              <>
                <p className="m-0 text-sm">
                  {item.deletedAt ? t("artifact.comments.deleted") : item.body}
                </p>
                {canEdit(item)
                  ? (
                    <ArtifactCommentEditor
                      comment={item}
                      onUpdated={() => {
                        onUpdated();
                        void replies.refetch();
                      }}
                    />
                  )
                  : null}
              </>
            ),
          }))
          : []}
        replyAction={{
          label: t("artifact.comments.reply"),
          onClick: onReply,
          disabled: busy,
          pressed: composer !== undefined,
        }}
        resolveAction={root.deletedAt || shared ? undefined : {
          label: t(
            root.status === "resolved"
              ? "artifact.comments.reopen"
              : "artifact.comments.resolve",
          ),
          onClick: onResolve,
          disabled: busy,
        }}
      />
      {!root.deletedAt && root.anchor
        ? <ArtifactAnchorDescription anchor={root.anchor} />
        : null}
      {canEdit(root)
        ? <ArtifactCommentEditor comment={root} onUpdated={onUpdated} />
        : null}
      {shared ? null : (
        <InlineLink
          className="text-primary-hover"
          href={`/tasks/${artifact.taskId}/artifacts/${artifact.id}?version=${
            encodeURIComponent(root.artifactVersionId)
          }&comment=${encodeURIComponent(root.id)}`}
        >
          {t("artifact.comments.original")}
        </InlineLink>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => setExpanded(!expanded)}>
          {t("artifact.comments.replies")}
        </Button>
      </div>
      {!root.deletedAt && selectable && artifact.taskTitle
        ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id={`artifact-comment-select-${root.id}`}
              checked={selected}
              onCheckedChange={(checked) => onSelect(checked === true)}
            />
            <Label htmlFor={`artifact-comment-select-${root.id}`}>
              {t("artifact.comments.select")}
            </Label>
          </div>
        )
        : null}
      {expanded
        ? (
          <div className="flex flex-col gap-2">
            {replies.isError
              ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {t("artifact.comments.error")}
                  </AlertDescription>
                </Alert>
              )
              : null}
            {replies.hasNextPage
              ? (
                <Button onClick={() => void replies.fetchNextPage()}>
                  {t("artifact.comments.more")}
                </Button>
              )
              : null}
          </div>
        )
        : null}
    </div>
  );
}
