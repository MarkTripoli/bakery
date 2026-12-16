import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Loader2Icon, XIcon } from "lucide-react";
import { DataTable } from "@/components/ui/data-table";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { LoadFailedState } from "@/components/load-failed";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
import type {
  OrganizationRepositoryRuleEntries,
  OrganizationRepositoryRulePreviewResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  organizationRepositoryRulePreviewQueryOptions,
  organizationRepositoryRulesQueryOptions,
} from "../../api/query.ts";
import { failureStatus } from "../../app/async-state.ts";
import type { ProtectedScope } from "../../app/query-scope.ts";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { sameEntry } from "./draft.ts";
import { focusAfterPaint } from "./focus.ts";
import type { RuleEntry } from "./presentation.ts";

type PreviewItem = OrganizationRepositoryRulePreviewResponse["items"][number];

/** A repository the change touches beyond inheriting it, the way the server classified it. */
function isAffected(item: PreviewItem): boolean {
  return item.status !== "inherited" || item.unsupported ||
    item.reactivatedRules.length > 0;
}

/**
 * The review step before publishing: what the draft would do to the
 * organization's repositories, asked of the server (nothing is computed
 * here), and the button that publishes it. Publishing stays off until the
 * preview has answered, because publishing without it is what this step
 * exists to prevent.
 */
export function ReviewPublishDialog(
  { baseRevision, entries, onOpenChange, onPublished, onStale, open, scope }: {
    /** The published revision the draft was made against. */
    baseRevision: number;
    /** The rules as they would be once published. */
    entries: readonly RuleEntry[];
    onOpenChange: (open: boolean) => void;
    onPublished: (revision: number) => void;
    /** A newer revision was published meanwhile (the server answered 412). */
    onStale: () => void;
    open: boolean;
    scope: ProtectedScope;
  },
) {
  const api = useBakeryApi();
  const { translate } = useI18n();
  const phone = useShellViewport() === "phone";
  const queryClient = useQueryClient();
  const [publishing, setPublishing] = useState(false);
  const [publishFailed, setPublishFailed] = useState(false);
  // One key per attempt; kept for a retry only when the outcome is unknown.
  const idempotencyKey = useRef<string | null>(null);

  const draftEntries = entries as unknown as OrganizationRepositoryRuleEntries;
  const preview = useInfiniteQuery({
    ...organizationRepositoryRulePreviewQueryOptions(api, scope, {
      expectedRevision: baseRevision,
      entries: draftEntries,
    }),
    enabled: open && Boolean(scope.organizationId),
  });
  // A draft made on a revision that is no longer the newest cannot be previewed or published.
  const stale = (error: unknown) => failureStatus(error) === 412;
  // A newer revision is in the rules and in the History under them. The
  // History is read again in the background: only the rules are waited for,
  // because what follows closes this dialog and moves focus to the notice, and
  // a slower History must not let the dialog hand focus back after that.
  const refreshRules = () => {
    void queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[3] === "repositoryRuleVersions.list",
    });
    return queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[3] === "repositoryRules.get",
    });
  };
  const previewStale = preview.isError && stale(preview.error);
  useEffect(() => {
    if (!previewStale) return;
    void refreshRules().then(onStale);
  }, [previewStale]);
  // A retry that works replaces the error with the answer: focus the way forward.
  const hadError = useRef(false);
  useEffect(() => {
    // Only a first read that failed: a failed Load more has its own way on.
    if (preview.isError && !preview.data) hadError.current = true;
    else if (preview.isSuccess && hadError.current) {
      hadError.current = false;
      focusAfterPaint(() =>
        document.querySelector<HTMLElement>('[data-testid="org-rules-publish"]')
      );
    }
  }, [preview.isError, preview.isSuccess, preview.data]);
  // The Load more button became a failure notice: its Try again is the way on.
  useEffect(() => {
    if (!preview.isFetchNextPageError) return;
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(
        '[data-testid="org-rules-loadmore-retry"]',
      )
    );
  }, [preview.isFetchNextPageError]);
  /** Loads the next page; when that was the last, the button is gone, so focus the rows. */
  const loadMore = async () => {
    const result = await preview.fetchNextPage();
    if (result.isError || result.hasNextPage) return;
    focusAfterPaint(() =>
      document.querySelector<HTMLElement>(
        '[role="dialog"] [data-slot="data-table"]',
      )
    );
  };
  const first = preview.data?.pages[0];
  const items = preview.data?.pages.flatMap((page) => page.items) ?? [];
  const affected = items.filter(isAffected);
  const revision = first?.draftRevision ?? baseRevision + 1;

  const publish = async () => {
    if (!scope.organizationId || publishing) return;
    setPublishing(true);
    setPublishFailed(false);
    idempotencyKey.current ??= crypto.randomUUID();
    const result = await api.publishOrganizationRepositoryRules({
      organizationId: scope.organizationId,
      expectedRevision: baseRevision,
      entries: draftEntries,
      idempotencyKey: idempotencyKey.current,
    });
    setPublishing(false);
    if (!result.ok && stale(result.error)) {
      idempotencyKey.current = null;
      await refreshRules();
      // A retry after a lost answer finds the first try already published:
      // the rules now say exactly what this draft says. That is a success.
      const published = queryClient.getQueryData(
        organizationRepositoryRulesQueryOptions(api, scope).queryKey,
      );
      if (
        published &&
        published.entries.length === entries.length &&
        entries.every((entry) =>
          published.entries.some((current) =>
            current.ruleKey === entry.ruleKey && sameEntry(current, entry)
          )
        )
      ) {
        onPublished(published.revision);
        return;
      }
      onStale();
      return;
    }
    if (!result.ok) {
      // A definite answer ends the attempt; no answer may be retried as the same one.
      if (failureStatus(result.error) !== null) idempotencyKey.current = null;
      setPublishFailed(true);
      return;
    }
    idempotencyKey.current = null;
    await queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey[3] === "repositoryRules.get" ||
        query.queryKey[3] === "repositoryRuleVersions.list",
    });
    onPublished(result.data.revision);
  };

  const effects = (item: PreviewItem): string[] => [
    ...(item.status === "overridden"
      ? [translate("settings.repositoryRules.publish.overridden")]
      : []),
    ...(item.status === "newly_locked"
      ? [translate("settings.repositoryRules.publish.newlyLocked")]
      : []),
    ...(item.unsupported
      ? [translate("settings.repositoryRules.publish.unsupported")]
      : []),
    ...(item.reactivatedRules.length > 0
      ? [translate("settings.repositoryRules.publish.reactivated")]
      : []),
  ];

  const count = (label: string, value: number) => (
    <div className="flex flex-col gap-1" key={label}>
      <p className="text-sm font-medium">{value}</p>
      <p className="text-sm text-muted-foreground">{label}</p>
    </div>
  );

  const body = (
    <div className="flex flex-col gap-4">
      {preview.isPending
        ? (
          <LoadingArea>
            <div
              aria-busy="true"
              aria-label={translate(
                "settings.repositoryRules.publish.checking",
              )}
              data-testid="org-rules-preview-loading"
              role="status"
            >
              <div className="flex flex-col gap-2">
                {[0, 1, 2].map((row) => (
                  <Skeleton className="h-9 w-full" key={row} />
                ))}
              </div>
            </div>
          </LoadingArea>
        )
        : null}
      {preview.isError && !preview.data && !previewStale
        ? (
          <LoadFailedState
            action={
              <Button
                aria-busy={preview.isFetching || undefined}
                disabled={preview.isFetching}
                onClick={() => void preview.refetch()}
                type="button"
              >
                {preview.isFetching
                  ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                  : null}
                {translate("core.actions.retry")}
              </Button>
            }
            size="panel"
            title={translate("settings.repositoryRules.publish.loadError")}
          />
        )
        : null}
      {first
        ? (
          <>
            <p className="text-sm">
              {translate("settings.repositoryRules.publish.body", {
                count: first.counts.repositories,
              })}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {count(
                translate("settings.repositoryRules.publish.inherited"),
                first.counts.inherited,
              )}
              {count(
                translate("settings.repositoryRules.publish.overridden"),
                first.counts.overridden,
              )}
              {count(
                translate("settings.repositoryRules.publish.newlyLocked"),
                first.counts.newlyLocked,
              )}
              {count(
                translate("settings.repositoryRules.publish.unsupported"),
                first.counts.unsupported,
              )}
            </div>
            {first.counts.unsupported > 0
              ? (
                <ArtifactNotice tone="warning">
                  {translate("settings.repositoryRules.publish.blocked", {
                    count: first.counts.unsupported,
                  })}
                </ArtifactNotice>
              )
              : null}
            {affected.length > 0
              ? (
                <DataTable<PreviewItem>
                  caption={translate(
                    "settings.repositoryRules.publish.affected",
                  )}
                  captionHidden
                  columns={[
                    {
                      id: "repository",
                      header: translate(
                        "settings.repositoryRules.publish.column.repository",
                      ),
                      cell: (item) => item.repositoryName,
                    },
                    {
                      id: "effect",
                      header: translate(
                        "settings.repositoryRules.publish.column.effect",
                      ),
                      cell: (item) => (
                        <div className="flex flex-wrap items-center gap-2">
                          {effects(item).map((label) => (
                            <Badge key={label} variant="secondary">
                              {label}
                            </Badge>
                          ))}
                        </div>
                      ),
                    },
                  ]}
                  getRowKey={(item) => item.repositoryId}
                  rows={affected}
                  state="ready"
                  variant="table"
                />
              )
              : !preview.hasNextPage
              ? (
                <p className="text-sm text-muted-foreground">
                  {translate("settings.repositoryRules.publish.noneAffected")}
                </p>
              )
              : null}
            {preview.isFetchNextPageError
              ? (
                <ArtifactNotice
                  action={
                    <Button
                      aria-busy={preview.isFetchingNextPage || undefined}
                      data-testid="org-rules-loadmore-retry"
                      disabled={preview.isFetchingNextPage}
                      onClick={() => void loadMore()}
                      type="button"
                      variant="outline"
                    >
                      {preview.isFetchingNextPage
                        ? (
                          <Loader2Icon
                            aria-hidden="true"
                            className="animate-spin"
                          />
                        )
                        : null}
                      {translate("core.actions.retry")}
                    </Button>
                  }
                  tone="error"
                >
                  {translate("settings.repositoryRules.publish.loadMoreError")}
                </ArtifactNotice>
              )
              : preview.hasNextPage
              ? (
                <Button
                  aria-busy={preview.isFetchingNextPage || undefined}
                  disabled={preview.isFetchingNextPage}
                  onClick={() => void loadMore()}
                  type="button"
                  variant="outline"
                >
                  {preview.isFetchingNextPage
                    ? (
                      <Loader2Icon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("settings.repositoryRules.publish.loadMore")}
                </Button>
              )
              : null}
          </>
        )
        : null}
      {publishFailed
        ? (
          <ArtifactNotice tone="error">
            {translate("settings.repositoryRules.publish.publishError")}
          </ArtifactNotice>
        )
        : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          onClick={() => onOpenChange(false)}
          type="button"
          variant="outline"
        >
          {translate("settings.repositoryRules.publish.back")}
        </Button>
        <Button
          aria-busy={publishing || undefined}
          data-testid="org-rules-publish"
          disabled={!preview.isSuccess || publishing}
          onClick={() => void publish()}
          type="button"
        >
          {publishing
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {translate("settings.repositoryRules.publish.confirm")}
        </Button>
      </div>
    </div>
  );

  const title = translate("settings.repositoryRules.publish.title", {
    revision,
  });
  const state = publishing ? "submitting" : publishFailed ? "error" : "open";
  const changeOpen = (next: boolean) => {
    if (!next && publishing) return;
    onOpenChange(next);
  };
  const closeButton = (
    <Button
      aria-label={translate("core.actions.close")}
      className="absolute top-4 right-4"
      disabled={publishing}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      <XIcon aria-hidden="true" />
    </Button>
  );
  return phone
    ? (
      <Sheet onOpenChange={changeOpen} open={open}>
        <SheetContent
          aria-busy={publishing || undefined}
          aria-describedby={undefined}
          className="max-h-[90dvh] overflow-y-auto"
          data-state-detail={state}
          showCloseButton={false}
          side="bottom"
        >
          <SheetClose asChild>{closeButton}</SheetClose>
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
          </SheetHeader>
          <div className="px-4 pb-4">{body}</div>
        </SheetContent>
      </Sheet>
    )
    : (
      <Dialog onOpenChange={changeOpen} open={open}>
        <DialogContent
          aria-busy={publishing || undefined}
          aria-describedby={undefined}
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
          data-state-detail={state}
          showCloseButton={false}
        >
          <DialogClose asChild>{closeButton}</DialogClose>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          {body}
        </DialogContent>
      </Dialog>
    );
}
