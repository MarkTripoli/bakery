import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { formatDate } from "@bakery/i18n";
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InlineLink } from "@/components/ui/inline-link";
import {
  DetailItem,
  DetailList,
  Notice,
} from "../../components/page-layout.tsx";
import { PageHero } from "@/components/ui/page-hero";
import {
  EmptyState,
  FailedState,
  LoadingRows,
  NoAccessState,
} from "@/components/ui/list-state";
import { HelpTip } from "../../components/help-tip.tsx";
import { ActionMenu } from "./action-menu.tsx";
import { useBakeryApi } from "../../api/context.tsx";
import type {
  StorageFileUse,
  StorageFileVersion,
  StorageFolderItem,
} from "../../api/client.ts";
import {
  effectiveAccessQueryOptions,
  storageFileUsesQueryOptions,
  storageFileVersionsQueryOptions,
} from "../../api/query.ts";
import { takesTextChange } from "@bakery/contracts/task-target-types";
import { useAccessRefusal } from "../../app/no-access.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import {
  LoadingArea,
  OfflineRead,
  useOffline,
} from "../../shell/offline-read.tsx";
import { formatFileSize } from "../file-size.ts";
import { itemKindText } from "./files-state.ts";
import { copyFileLink, downloadStoredFile } from "./file-actions.ts";
import { FilePreview } from "./FilePreview.tsx";
import { durationText } from "../media-format.ts";
import { mismatchSubject } from "./mismatch-selection.ts";
import { offersDownload } from "../preview-actions.ts";
import { type ReactNode, useState } from "react";
import { useShellViewport } from "../../app/responsive.ts";
import { DESTRUCTIVE_ACTIONS, type EntryAction } from "./file-changes.tsx";

export type FileTab = "details" | "versions" | "uses";

export function FileDetails(
  {
    file,
    tab,
    onTab,
    onClose,
    revision,
    onRevision,
    backLabel,
    pager,
    onNewVersion,
    uploadRows,
    location,
    changes = [],
    onChange,
  }: {
    readonly changes?: readonly EntryAction[];
    readonly onChange?: (action: EntryAction) => void;
    readonly onNewVersion?: () => void;
    readonly uploadRows?: ReactNode;
    readonly file: StorageFolderItem;
    readonly location: string;
    readonly backLabel: string;
    readonly tab: FileTab;
    readonly onTab: (tab: FileTab) => void;
    readonly onClose: () => void;
    readonly revision: number | undefined;
    readonly onRevision: (revision: number | undefined) => void;
    readonly pager?: {
      readonly index: number;
      readonly count: number;
      readonly onPrevious: (() => void) | undefined;
      readonly onNext: (() => void) | undefined;
    } | undefined;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale, timeZone } = useI18n();
  const offline = useOffline();
  const refuses = useAccessRefusal();
  const ready = scope.organizationId !== null;
  const versions = useInfiniteQuery({
    ...storageFileVersionsQueryOptions(api, scope, file.id),
    enabled: ready,
  });
  const uses = useInfiniteQuery({
    ...storageFileUsesQueryOptions(api, scope, file.id),
    enabled: ready && tab === "uses",
  });
  const navigate = useNavigate();
  const access = useQuery({
    ...effectiveAccessQueryOptions(api, scope),
    enabled: ready,
  });
  const canStartTasks = access.data?.role === "admin" ||
    access.data?.role === "developer";
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const onPhone = useShellViewport() === "phone";
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const [linkCopy, setLinkCopy] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(file.path);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };
  const copyLink = async () => {
    setLinkCopy((await copyFileLink(file.id)) ? "copied" : "failed");
  };
  const download = async () => {
    setDownloadFailed(false);
    if (scope.organizationId === null) return;
    const outcome = await downloadStoredFile(
      api,
      scope.organizationId,
      file,
      shown?.revision,
      shown?.mediaType,
    );
    if (outcome === "mismatch") setBytesMismatch(true);
    else if (outcome === "failed") setDownloadFailed(true);
  };
  const versionRows = versions.data?.pages.flatMap((page) => page.items) ?? [];
  const useRows = uses.data?.pages.flatMap((page) => page.items) ?? [];
  const current = versionRows.find((version) => version.isCurrent) ?? null;
  const [bytesMismatch, setBytesMismatch] = useState(false);
  const subject = mismatchSubject(file.id, revision);
  const [mismatchFor, setMismatchFor] = useState(subject);
  if (mismatchFor !== subject) {
    setMismatchFor(subject);
    setBytesMismatch(false);
    setDownloadFailed(false);
    setLinkCopy("idle");
  }

  const shown = revision === undefined || revision === current?.revision
    ? null
    : versionRows.find((version) => version.revision === revision) ?? null;
  const downloadWithheld = !offersDownload({
    mismatch: bytesMismatch,
    contentRemoved: shown?.contentRemoved ?? file.contentRemoved,
  });

  const changeable = [current, shown ?? current].every((version) =>
    version !== null && !version.contentRemoved &&
    takesTextChange(version.mediaType)
  );
  const changeFrom = changeable && !file.contentRemoved
    ? shown ?? current
    : null;

  const day = (value: string) =>
    formatDate(new Date(value), locale, { dateStyle: "medium", timeZone });
  const when = (value: string) =>
    formatDate(new Date(value), locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    });
  const size = (bytes: number) => formatFileSize(bytes, locale, translate);
  const taskLink = (taskId: string, title: string): ReactNode => (
    <InlineLink
      href={`/tasks/${taskId}`}
      aria-label={translate("files.madeBy.openItem", { item: title })}
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: "/tasks/$taskId", params: { taskId } });
      }}
    >
      {title}
    </InlineLink>
  );
  const fromTask = (version: StorageFileVersion): ReactNode => {
    if (version.sourceTaskId === null || version.sourceTaskTitle === null) {
      return null;
    }
    const parts = translate("files.madeBy.fromTask", { task: "\u0000" })
      .split("\u0000");
    return (
      <span className="text-sm text-muted-foreground">
        {parts[0]}
        {taskLink(version.sourceTaskId, version.sourceTaskTitle)}
        {parts[1] ?? ""}
      </span>
    );
  };
  const madeBy = (version: StorageFileVersion | null): ReactNode => {
    if (version === null) return translate("files.madeBy.unknown");
    const origin = fromTask(version);
    if (origin !== null) {
      return (
        <span className="flex flex-col">
          {madeByNamed(version)}
          {origin}
        </span>
      );
    }
    return madeByNamed(version);
  };
  const madeByNamed = (version: StorageFileVersion): ReactNode => {
    if (version.makerKind === "step" && version.stepName !== null) {
      const item = version.workItemTitle ?? "";
      const taskId = version.workItemId;
      const parts = translate("files.madeBy.step", {
        step: version.stepName,
        item: "\u0000",
      }).split("\u0000");
      return (
        <>
          {parts[0]}
          {taskId === null ? item : (
            <InlineLink
              href={`/tasks/${taskId}`}
              aria-label={translate("files.madeBy.openItem", { item })}
              onClick={(event) => {
                event.preventDefault();
                void navigate({ to: "/tasks/$taskId", params: { taskId } });
              }}
            >
              {item}
            </InlineLink>
          )}
          {parts[1] ?? ""}
        </>
      );
    }
    if (version.makerKind === "agent") {
      return (
        <span className="flex flex-col">
          {madeByText(version)}
          <span className="text-sm text-muted-foreground">
            {version.makerName === null
              ? translate("files.madeBy.agentAccessUnknown")
              : translate("files.madeBy.agentAccess", {
                person: version.makerName,
              })}
          </span>
        </span>
      );
    }
    return version.makerName ?? translate("files.madeBy.unknown");
  };
  const byAgent = (version: StorageFileVersion): boolean =>
    version.makerKind === "agent" || version.makerKind === "step";
  const madeByText = (version: StorageFileVersion | null): string => {
    if (version === null) return translate("files.madeBy.unknown");
    if (version.makerKind === "step" && version.stepName !== null) {
      return translate("files.madeBy.step", {
        step: version.stepName,
        item: version.workItemTitle ?? "",
      });
    }
    if (version.makerKind === "agent") {
      const person = version.makerName;
      if (person === null) {
        return version.agentName === null
          ? translate("files.madeBy.agentAlone")
          : translate("files.madeBy.agentOnly", { agent: version.agentName });
      }
      return version.agentName === null
        ? translate("files.madeBy.agentUnnamed", { person })
        : translate("files.madeBy.agent", {
          agent: version.agentName,
          person,
        });
    }
    return version.makerName ?? translate("files.madeBy.unknown");
  };
  const artifactTarget = file.artifactId !== null && current?.workItemId
    ? { taskId: current.workItemId, artifactId: file.artifactId }
    : null;
  const more = (
    query: {
      hasNextPage: boolean;
      isFetchingNextPage: boolean;
      fetchNextPage: () => unknown;
    },
  ) =>
    query.hasNextPage
      ? (
        <Button
          variant="outline"
          className="self-start pointer-coarse:h-11"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage
            ? translate("files.loadingMore")
            : translate("files.loadMore")}
        </Button>
      )
      : null;

  const detailsTab = (
    <div className="flex flex-col gap-4">
      {current?.contentRemoved === true && current.removedAt !== null
        ? (
          <Notice tone="information">
            {translate("files.removed", { date: day(current.removedAt) })}
          </Notice>
        )
        : null}
      <DetailList>
        <DetailItem
          data-slot="detail-item"
          title={translate("files.detail.location")}
        >
          {location}
        </DetailItem>
        <DetailItem
          data-slot="detail-item"
          title={translate("files.detail.kind")}
        >
          {itemKindText(file, translate)}
        </DetailItem>
        <DetailItem
          data-slot="detail-item"
          title={translate("files.detail.type")}
        >
          {shown?.mediaType ?? file.mediaType ?? "—"}
        </DetailItem>
        <DetailItem
          data-slot="detail-item"
          title={translate("files.detail.size")}
        >
          {shown
            ? size(shown.sizeBytes)
            : file.sizeBytes === null
            ? "—"
            : size(file.sizeBytes)}
        </DetailItem>
        {file.durationMs === null || file.durationMs === undefined
          ? null
          : (
            <DetailItem
              data-slot="detail-item"
              title={translate("files.detail.duration")}
            >
              {durationText(file.durationMs)}
            </DetailItem>
          )}
        <DetailItem
          data-slot="detail-item"
          title={translate("files.detail.changed")}
        >
          {when(shown?.createdAt ?? file.updatedAt)}
        </DetailItem>
        <DetailItem
          data-slot="detail-item"
          title={translate("files.detail.madeBy")}
        >
          {versions.isPending ? <LoadingArea>…</LoadingArea> : madeBy(current)}
        </DetailItem>
      </DetailList>
    </div>
  );

  const note = file.policy === "record"
    ? translate("files.versions.note.record")
    : file.policy === "scratch"
    ? translate("files.versions.note.scratch")
    : translate("files.versions.note.working");

  const noAccess = (
    <div data-testid="no-access">
      <NoAccessState
        body={translate("shell.states.noAccessDescription")}
        title={translate("shell.states.noAccessTitle", {
          page: translate("files.title"),
        })}
      />
    </div>
  );
  const versionsTab = versions.isError && refuses(versions.error)
    ? noAccess
    : versions.isError
    ? (
      <FailedState
        body={translate("files.errorBody")}
        onRetry={() => void versions.refetch()}
        retryLabel={translate("files.retry")}
        title={translate("files.panel.error")}
      />
    )
    : offline && versions.isPending
    ? <OfflineRead />
    : versions.isPending
    ? <LoadingRows label={translate("files.versions.loading")} rows={3} />
    : versionRows.length === 0
    ? <EmptyState body={note} title={translate("files.versions.empty")} />
    : (
      <div className="flex flex-col gap-4">
        <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
          {versionRows.map((version) => (
            <li key={version.id} className="py-1 first:pt-0 last:pb-0">
              <div
                data-slot="version-row"
                className="flex min-w-0 flex-col gap-1 rounded-md px-2 py-2 hover:bg-muted/50"
              >
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onRevision(
                        version.isCurrent ? undefined : version.revision,
                      )}
                    aria-label={translate(
                      byAgent(version)
                        ? "files.version.chooseAgent"
                        : "files.version.choose",
                      { number: version.revision },
                    )}
                    className="h-auto px-0 text-left font-medium hover:bg-transparent pointer-coarse:min-h-11"
                  >
                    {translate("files.version.title", {
                      number: version.revision,
                    })}
                  </Button>
                  {version.isCurrent
                    ? <Badge>{translate("files.version.current")}</Badge>
                    : null}
                  {!byAgent(version)
                    ? null
                    : (
                      <span className="flex items-center gap-1">
                        <Badge variant="secondary">
                          {translate("files.version.agentBadge")}
                        </Badge>
                        <HelpTip
                          label={translate("files.version.agentHelpLabel")}
                        >
                          {translate("files.version.agentHelp")}
                        </HelpTip>
                      </span>
                    )}
                  {shown?.revision === version.revision
                    ? (
                      <Badge variant="secondary">
                        {translate("files.version.viewing")}
                      </Badge>
                    )
                    : null}
                </div>
                <p className="m-0 text-sm text-muted-foreground">
                  {version.contentRemoved && version.removedAt !== null
                    ? translate("files.version.removed", {
                      date: day(version.removedAt),
                    })
                    : version.sourceTaskTitle === null
                    ? translate("files.version.line", {
                      when: when(version.createdAt),
                      who: madeByText(version),
                      size: size(version.sizeBytes),
                    })
                    : translate("files.version.lineFromTask", {
                      when: when(version.createdAt),
                      who: madeByText(version),
                      size: size(version.sizeBytes),
                      task: version.sourceTaskTitle,
                    })}
                </p>
              </div>
            </li>
          ))}
        </ul>
        {more(versions)}
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
    );

  const useLine = (use: StorageFileUse) =>
    use.inputName === null
      ? translate("files.use.lineNoInput", {
        number: use.revision,
        when: when(use.usedAt),
      })
      : translate("files.use.line", {
        input: use.inputName,
        number: use.revision,
        when: when(use.usedAt),
      });
  const UseTitle = ({ use }: { readonly use: StorageFileUse }) => {
    const navigate = useNavigate();
    return (
      <InlineLink
        href={`/tasks/${use.workItemId}`}
        onClick={(event) => {
          event.preventDefault();
          void navigate({
            to: "/tasks/$taskId",
            params: { taskId: use.workItemId },
          });
        }}
      >
        {use.workItemTitle}
      </InlineLink>
    );
  };
  const usesTab = uses.isError && refuses(uses.error)
    ? noAccess
    : uses.isError
    ? (
      <FailedState
        body={translate("files.errorBody")}
        onRetry={() => void uses.refetch()}
        retryLabel={translate("files.retry")}
        title={translate("files.panel.error")}
      />
    )
    : offline && uses.isPending
    ? <OfflineRead />
    : uses.isPending
    ? <LoadingRows label={translate("files.uses.loading")} rows={3} />
    : useRows.length === 0
    ? (
      <EmptyState
        body={translate("files.uses.empty.description")}
        title={translate("files.uses.empty.title")}
      />
    )
    : (
      <div className="flex flex-col gap-4">
        <DetailList>
          {useRows.map((use) => (
            <DetailItem
              key={use.id}
              data-slot="detail-item"
              title={<UseTitle use={use} />}
            >
              {use.folderPath === null
                ? useLine(use)
                : (
                  <span className="flex flex-col">
                    {useLine(use)}
                    <span className="text-muted-foreground">
                      {translate("files.use.throughFolder", {
                        path: use.folderPath,
                      })}
                    </span>
                  </span>
                )}
            </DetailItem>
          ))}
        </DetailList>
        {more(uses)}
        <p className="text-sm text-muted-foreground">
          {translate("files.uses.note")}
        </p>
      </div>
    );

  const downloadButton = (shown?.contentRemoved ?? file.contentRemoved) ||
      downloadWithheld
    ? null
    : (
      <Button className="pointer-coarse:h-11" onClick={() => void download()}>
        {shown === null
          ? translate("files.action.download")
          : translate("files.action.downloadVersion")}
      </Button>
    );
  const openArtifact = () => {
    if (artifactTarget === null) return;
    void navigate({
      to: "/tasks/$taskId/artifacts/$artifactId",
      params: artifactTarget,
    });
  };
  const changeThis = () => {
    if (changeFrom === null) return;
    void navigate({
      to: "/tasks/new",
      search: { file: file.id, version: changeFrom.id },
    });
  };
  const moreActions = [
    ...(artifactTarget === null
      ? []
      : [{ id: "open", label: translate("files.action.open") }]),
    { id: "link", label: translate("files.viewer.copyLink") },
    { id: "path", label: translate("files.action.copyPath") },
    ...(onNewVersion === undefined || !onPhone
      ? []
      : [{ id: "version", label: translate("files.upload.newVersion") }]),
    ...(canStartTasks && changeFrom !== null
      ? [{ id: "change", label: translate("files.action.changeThis") }]
      : []),
    ...changes.map((action) => ({
      id: action,
      label: translate(`files.change.${action}`),
      ...(DESTRUCTIVE_ACTIONS.has(action) ? { tone: "danger" as const } : {}),
    })),
  ];
  const kindLabel = itemKindText(file, translate);
  const pagerNode = pager === undefined
    ? undefined
    : (
      <span className="flex flex-wrap items-center gap-2" data-pager="true">
        <Button
          variant="ghost"
          size="icon-sm"
          className="pointer-coarse:size-11"
          aria-label={translate("files.viewer.previous")}
          aria-disabled={pager.onPrevious === undefined}
          onClick={pager.onPrevious}
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
        <span className="text-sm text-muted-foreground">
          {translate("files.viewer.position", {
            index: pager.index,
            count: pager.count,
          })}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="pointer-coarse:size-11"
          aria-label={translate("files.viewer.next")}
          aria-disabled={pager.onNext === undefined}
          onClick={pager.onNext}
        >
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </span>
    );
  const selectMore = (id: string) => {
    setMoreOpen(false);
    if (id === "open") {
      openArtifact();
    } else if (id === "link") {
      void copyLink();
    } else if (id === "path") {
      void copyPath();
    } else if (id === "version") {
      onNewVersion?.();
    } else if (id === "change") {
      changeThis();
    } else {
      const action = changes.find((one) => one === id);
      if (action !== undefined) {
        onChange?.(action);
      }
    }
  };
  const toolbar = (
    <div
      className="flex flex-wrap items-center gap-2"
      data-toolbar="file"
      data-trailing-popover="true"
    >
      {downloadButton}
      {onNewVersion === undefined || onPhone ? null : (
        <Button
          variant="outline"
          className="pointer-coarse:h-11"
          onClick={onNewVersion}
        >
          {translate("files.upload.newVersion")}
        </Button>
      )}
      <ActionMenu
        label={translate("files.action.moreLabel")}
        align="end"
        open={moreOpen}
        onOpenChange={setMoreOpen}
        trigger={<EllipsisIcon aria-hidden="true" />}
        triggerLabel={translate("files.action.moreLabel")}
        items={moreActions}
        onSelect={selectMore}
      />
    </div>
  );
  const status = (message: string) => (
    <p className="text-sm text-muted-foreground" role="status">
      {message}
    </p>
  );

  return (
    <div className="flex flex-col gap-4" data-testid="file-details">
      {onPhone
        ? (
          <InlineLink
            href="#back"
            className="inline-flex items-center gap-1 self-start no-underline pointer-coarse:min-h-11"
            onClick={(event) => {
              event.preventDefault();
              onClose();
            }}
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
            {backLabel}
          </InlineLink>
        )
        : null}
      <PageHero
        title={file.displayName ?? file.name}
        lead={
          <span
            className="flex flex-wrap items-center gap-2"
            data-header="named"
          >
            <span>{kindLabel}</span>
            {pagerNode}
          </span>
        }
        actions={toolbar}
      />
      {shown !== null
        ? (
          <div className="flex flex-col gap-2">
            <Notice tone="information">
              {translate("files.version.notice", {
                number: shown.revision,
                total: current?.revision ?? versionRows.length,
                when: when(shown.createdAt),
              })}
            </Notice>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                onClick={() => onRevision(undefined)}
              >
                {translate("files.version.backToCurrent")}
              </Button>
            </div>
          </div>
        )
        : null}
      <FilePreview
        file={file}
        version={shown}
        full
        onMismatch={setBytesMismatch}
        downloadRefused={bytesMismatch}
      />
      {uploadRows}
      {linkCopy === "copied" || copy === "copied"
        ? status(translate(
          linkCopy === "copied"
            ? "files.viewer.linkCopied"
            : "files.action.copied",
        ))
        : null}
      {linkCopy === "failed"
        ? status(translate("files.viewer.linkFailed"))
        : null}
      {copy === "failed" ? status(translate("files.action.copyFailed")) : null}
      {downloadFailed
        ? (
          <Notice tone="error">
            {translate("files.action.downloadFailed")}
          </Notice>
        )
        : null}
      <Tabs value={tab} onValueChange={(id) => onTab(id as FileTab)}>
        <TabsList variant="line" aria-label={translate("files.tab.label")}>
          <TabsTrigger value="details">
            {translate("files.tab.details")}
          </TabsTrigger>
          <TabsTrigger value="versions">
            {translate("files.tab.versions")}
          </TabsTrigger>
          <TabsTrigger value="uses">{translate("files.tab.uses")}</TabsTrigger>
        </TabsList>
        <TabsContent value="details">{detailsTab}</TabsContent>
        <TabsContent value="versions">{versionsTab}</TabsContent>
        <TabsContent value="uses">{usesTab}</TabsContent>
      </Tabs>
    </div>
  );
}
