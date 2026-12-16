import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { formatDate, unplacedStepTitle } from "@bakery/i18n";
import {
  ChevronLeftIcon,
  FileIcon,
  FilmIcon,
  FolderIcon,
  ImageIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Notice, PageTitle } from "../components/page-layout.tsx";
import { LoadFailedState, NothingHereState } from "../components/states.tsx";
import { InlineLink } from "../components/ui/inline-link.tsx";
import { useBakeryApi } from "../api/context.tsx";
import type { FolderOrder, StorageFolderItem } from "../api/client.ts";
import {
  storageFolderChainQueryOptions,
  storageFolderEntriesQueryOptions,
  storageRootsQueryOptions,
} from "../api/query.ts";
import { leaveDeadEnd } from "../app/dead-end.ts";
import { useShellViewport } from "../app/responsive.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { NoAccess, useAccessRefusal } from "../app/no-access.tsx";
import { ShellActiveNavigation, ShellSlot } from "../shell/shell-slots.tsx";
import { FileDetails, type FileTab } from "./files/FileDetails.tsx";
import { FolderCrumbMenu } from "./files/FolderCrumbMenu.tsx";
import { FileRowMenu } from "./files/FileRowMenu.tsx";
import { PhoneSortMenu } from "./files/PhoneSortMenu.tsx";
import {
  type FolderSortColumn,
  nextOrder,
  orderInAddress,
  orderOf,
} from "./files/folder-order.ts";
import { FOLDER_COUNT_ATTEMPTS } from "./files/folder-totals.ts";
import { relativeTime } from "./files/relative-time.ts";
import { folderKeys } from "./files/folder-keys.ts";
import { isLibraryPath, LibraryFilesPage } from "./files/LibraryFilesPage.tsx";
import {
  FileSearchControls,
  FileSearchResults,
  isSearching,
  libraryItemTarget,
  MEDIA_GROUPS,
  type MediaGroup,
  type SearchState,
} from "./files/FileSearch.tsx";
import {
  filesHref,
  isOtherRoot,
  isOwnFolder,
  itemKindText,
  rootNameKey,
  runFolderName,
  topNameKey,
} from "./files/files-state.ts";
import { FolderCards, splitRoots } from "./files/FolderCards.tsx";
import { LoadingArea } from "../shell/offline-read.tsx";
import { durationText } from "./media-format.ts";
import { formatFileSize } from "./file-size.ts";
import { chooseFiles } from "./files/choose-files.ts";
import { DropArea } from "./files/DropArea.tsx";
import { UploadList } from "./files/UploadList.tsx";
import { useUploads } from "./files/use-uploads.ts";
import {
  entryActions,
  inTrash,
  useFileChanges,
} from "./files/file-changes.tsx";

type PosterKind = "video" | "folder" | "file" | "image";

const POSTER_ICONS = {
  video: FilmIcon,
  folder: FolderIcon,
  file: FileIcon,
  image: ImageIcon,
} as const;

function MediaPoster(
  { kind, size, src }: Readonly<{
    kind: PosterKind;
    size: "default" | "compact";
    src: string | undefined;
  }>,
) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  useEffect(() => setFailedSrc(null), [src]);
  const picture = src !== undefined && failedSrc !== src;
  const Icon = POSTER_ICONS[kind];
  return (
    <span
      aria-hidden="true"
      data-slot="media-poster"
      data-kind={kind}
      data-thumbnail={picture ? "true" : undefined}
      data-size={size}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground",
        size === "compact" ? "size-8" : "size-12",
      )}
    >
      {picture
        ? (
          <img
            alt=""
            decoding="async"
            loading="lazy"
            onError={() => setFailedSrc(src)}
            src={src}
            className="size-full object-cover"
          />
        )
        : (
          <Icon
            aria-hidden="true"
            className={size === "compact" ? "size-4" : "size-6"}
          />
        )}
    </span>
  );
}

type FileColumn = Readonly<{
  id: string;
  header: ReactNode;
  cell: (row: StorageFolderItem) => ReactNode;
  sortable?: boolean;
  widthClass?: string;
  align?: "end";
  nowrap?: boolean;
}>;

export function FilesPage({ path }: { readonly path: string }) {
  return isLibraryPath(path)
    ? <LibraryFilesPage path={path} />
    : <StorageFilesPage path={path} />;
}

const QUIET_LINK =
  "min-w-0 truncate font-medium text-foreground no-underline hover:underline";

const THUMBNAIL_POLL_MS = 8_000;
const THUMBNAIL_POLL_LIMIT = 40;

function StorageFilesPage({ path }: { readonly path: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const viewport = useShellViewport();
  const phone = viewport === "phone";
  const [recount, setRecount] = useState(0);
  const [rowActionFailed, setRowActionFailed] = useState(false);
  const { translate, locale, timeZone } = useI18n();
  const ready = scope.organizationId !== null;
  const atTop = path === "";

  const roots = useQuery({
    ...storageRootsQueryOptions(api, scope),
    enabled: ready && (atTop || viewport !== "phone"),
  });
  const chain = useQuery({
    ...storageFolderChainQueryOptions(api, scope, path),
    enabled: ready && !atTop,
  });
  const folder = chain.data?.at(-1) ?? null;
  const search = useSearch({ strict: false }) as {
    file?: string;
    tab?: FileTab;
    version?: number;
    q?: string;
    type?: MediaGroup;
    kind?: string;
    by?: string;
    fact?: string;
    sort?: FolderSortColumn;
    dir?: FolderOrder["direction"];
    in?: "all";
  };
  const order = orderOf(search);
  const entries = useInfiniteQuery({
    ...storageFolderEntriesQueryOptions(
      api,
      scope,
      folder?.id ?? "",
      order,
    ),
    enabled: ready && folder !== null,
    refetchInterval: (query) =>
      query.state.dataUpdateCount < THUMBNAIL_POLL_LIMIT &&
        query.state.data?.pages.some((page) =>
            page.items.some((item) => item.thumbnailState === "pending")
          ) === true
        ? THUMBNAIL_POLL_MS
        : false,
  });

  const searchState: SearchState = {
    q: search.q ?? "",
    kind: search.kind,
    by: search.by,
    // A fact belongs to a kind: without one the control is disabled and empty,
    // so a fact left in the address must not narrow a search the page does not show.
    fact: search.kind === undefined ? undefined : search.fact,
    type: search.type !== undefined &&
        (MEDIA_GROUPS as readonly string[]).includes(search.type)
      ? search.type
      : undefined,
    everywhere: atTop || search.in === "all",
  };
  const searching = isSearching(searchState);
  const tab: FileTab = search.tab === "versions" || search.tab === "uses"
    ? search.tab
    : "details";
  const setSearch = (
    next: {
      file?: string | undefined;
      tab?: "versions" | "uses" | undefined;
      version?: number | undefined;
      q?: string | undefined;
      type?: MediaGroup | undefined;
      kind?: string | undefined;
      by?: string | undefined;
      fact?: string | undefined;
      sort?: FolderSortColumn | undefined;
      dir?: FolderOrder["direction"] | undefined;
      in?: "all" | undefined;
    },
  ) => {
    const merged = {
      file: search.file,
      tab: search.tab === "details" ? undefined : search.tab,
      version: search.version,
      q: search.q,
      type: search.type,
      kind: search.kind,
      by: search.by,
      fact: search.fact,
      sort: search.sort,
      dir: search.dir,
      in: search.in,
      ...next,
    };
    const query: {
      file?: string;
      tab?: "versions" | "uses";
      version?: number;
      q?: string;
      type?: MediaGroup;
      kind?: string;
      by?: string;
      fact?: string;
      sort?: FolderSortColumn;
      dir?: FolderOrder["direction"];
      in?: "all";
    } = {};
    if (merged.q !== undefined && merged.q !== "") query.q = merged.q;
    if (merged.type !== undefined) query.type = merged.type;
    if (merged.kind !== undefined) query.kind = merged.kind;
    if (merged.by !== undefined) query.by = merged.by;
    if (merged.fact !== undefined && merged.kind !== undefined) {
      query.fact = merged.fact;
    }
    if (merged.sort !== undefined) query.sort = merged.sort;
    if (merged.dir !== undefined) query.dir = merged.dir;
    if (merged.in !== undefined) query.in = merged.in;
    if (merged.file !== undefined) query.file = merged.file;
    if (merged.tab !== undefined) query.tab = merged.tab;
    if (merged.version !== undefined) query.version = merged.version;
    if (atTop) {
      void navigate({ to: "/files", search: query, replace: true });
    } else {
      void navigate({
        to: "/files/$",
        params: { _splat: path.slice(1) },
        search: query,
        replace: true,
      });
    }
  };

  const open = (target: string) =>
    void navigate({ to: "/files/$", params: { _splat: target.slice(1) } });
  const goTop = () => void navigate(leaveDeadEnd({ to: "/files" }));
  const goUp = () => {
    const above = path.slice(0, path.lastIndexOf("/"));
    if (above === "") void navigate({ to: "/files" });
    else open(above);
  };
  const changeOrder = (next: FolderOrder) => {
    const written = orderInAddress(next);
    setSearch({
      sort: written.sort,
      dir: written.dir,
      file: undefined,
      tab: undefined,
      version: undefined,
    });
  };

  const nameOf = (item: StorageFolderItem) => {
    if (item.runFolder) return runFolderName(translate, item, item.name);
    if (isOwnFolder(item)) {
      return translate("files.root.yoursName");
    }
    const designed = item.parentId === null ? rootNameKey(item) : null;
    return designed !== null
      ? translate(designed)
      : item.displayName ?? item.name;
  };

  const changes = useFileChanges({
    onLeft: (item) => {
      if (search.file === item.id) {
        setSearch({ file: undefined, tab: undefined, version: undefined });
      }
    },
  });
  const rowMenu = (row: StorageFolderItem) => (
    <FileRowMenu
      file={row}
      name={nameOf(row)}
      onFailed={() => setRowActionFailed(true)}
      changes={entryActions(row, changes.admin)}
      onChange={(action) => changes.act(row, nameOf(row), action)}
    />
  );
  const { uploads, list: uploadList } = useUploads();
  const addable = uploads !== null && folder?.canAddFiles === true
    ? { uploads, folder }
    : null;
  const dropFiles = addable === null
    ? null
    : (files: readonly File[]) =>
      addable.uploads.add(files, {
        kind: "folder",
        folderId: addable.folder.id,
        folderPath: addable.folder.path,
      });
  const uploadButton = (testId: string) =>
    dropFiles === null ? undefined : (
      <Button
        className="pointer-coarse:h-11"
        data-testid={testId}
        onClick={() => chooseFiles({ multiple: true }, dropFiles)}
      >
        {translate("files.upload.action")}
      </Button>
    );
  const canNewFolder = folder?.canAddFiles === true && !inTrash(folder.path);
  const newFolderButton = (testId: string) =>
    !canNewFolder || folder === null ? undefined : (
      <Button
        variant="outline"
        className="pointer-coarse:h-11"
        data-testid={testId}
        onClick={() => changes.newFolder(folder.path, folderTitle)}
      >
        {translate("files.change.newFolder")}
      </Button>
    );
  const folderActions = (suffix: string) =>
    dropFiles === null && !canNewFolder ? undefined : (
      <div
        className={phone && dropFiles !== null && canNewFolder
          ? "grid grid-cols-2 gap-2"
          : "flex flex-wrap items-center gap-2"}
      >
        {newFolderButton(`files-new-folder${suffix}`)}
        {uploadButton(`files-upload${suffix}`)}
      </div>
    );
  const justSaved = new Set(
    uploadList.flatMap((upload) =>
      upload.state.step === "saved" ? [upload.state.fileId] : []
    ),
  );
  const savedBadge = (item: StorageFolderItem) =>
    justSaved.has(item.id)
      ? <Badge variant="secondary">{translate("files.upload.saved")}</Badge>
      : null;

  const name = (item: StorageFolderItem) =>
    item.kind === "folder"
      ? (
        <InlineLink
          href={filesHref(item.path)}
          className={QUIET_LINK}
          data-name="true"
          title={nameOf(item)}
          onClick={(event) => {
            event.preventDefault();
            open(item.path);
          }}
        >
          {nameOf(item)}
        </InlineLink>
      )
      : (
        <InlineLink
          href={`?file=${item.id}`}
          className={QUIET_LINK}
          data-name="true"
          title={nameOf(item)}
          onClick={(event) => {
            event.preventDefault();
            setSearch({
              file: item.id,
              tab: undefined,
              version: undefined,
            });
          }}
        >
          {nameOf(item)}
        </InlineLink>
      );

  const isVideo = (item: StorageFolderItem) =>
    item.kind === "file" && item.mediaType?.startsWith("video/") === true;
  const isPicture = (item: StorageFolderItem) =>
    item.kind === "file" && item.mediaType?.startsWith("image/") === true;
  const poster = (
    item: StorageFolderItem,
    size: "default" | "compact" = "default",
  ) => (
    <MediaPoster
      size={size}
      src={item.kind === "file" && item.thumbnailState === "ready" &&
          scope.organizationId !== null
        ? api.files.thumbnailUrl(scope.organizationId, item.id)
        : undefined}
      kind={isVideo(item)
        ? "video"
        : isPicture(item)
        ? "image"
        : item.kind === "folder"
        ? "folder"
        : "file"}
    />
  );
  const named = (item: StorageFolderItem) => (
    <span className="flex min-w-0 items-center gap-2" data-line="media">
      {poster(item, "compact")}
      {name(item)}
    </span>
  );
  const bytesText = (bytes: number) => formatFileSize(bytes, locale, translate);
  const totalsKnown = (item: StorageFolderItem) =>
    item.kind === "folder" && typeof item.totalBytes === "number" &&
    typeof item.fileCount === "number";
  const folderSizeText = (item: StorageFolderItem) => {
    if (!totalsKnown(item)) {
      return translate(
        recount >= FOLDER_COUNT_ATTEMPTS
          ? "files.size.uncounted"
          : "files.size.counting",
      );
    }
    return item.fileCount === 0
      ? translate("files.size.emptyFolder")
      : translate("files.size.folder", {
        size: bytesText(item.totalBytes ?? 0),
        count: item.fileCount ?? 0,
      });
  };
  const size = (item: StorageFolderItem) => {
    if (item.kind === "folder") return folderSizeText(item);
    if (item.sizeBytes === null) return translate("files.size.none");
    return bytesText(item.sizeBytes);
  };
  const phoneLine = (row: StorageFolderItem) =>
    row.kind === "folder"
      ? totalsKnown(row)
        ? row.fileCount === 0
          ? translate("files.size.emptyFolder")
          : translate("files.size.folder", {
            size: bytesText(row.totalBytes ?? 0),
            count: row.fileCount ?? 0,
          })
        : folderSizeText(row)
      : [
        itemKindText(row, translate),
        row.durationMs === null || row.durationMs === undefined
          ? ""
          : durationText(row.durationMs),
        row.madeByStepKey === null || row.madeByStepKey === undefined
          ? ""
          : unplacedStepTitle(translate, row.madeByStepKey),
        size(row),
        relativeTime(row.updatedAt, locale, Date.now(), timeZone),
      ].filter((part) => part !== "").join(" · ");

  const chainItems = chain.data ?? [];
  const crumbs = [
    { label: translate("files.breadcrumb.root"), href: "/files" },
    ...chainItems.map((item, index) => {
      const above = chainItems[index - 1];
      return {
        label: nameOf(item),
        href: filesHref(item.path),
        menu: (
          <FolderCrumbMenu
            parentId={above?.id ?? null}
            parentName={above === undefined
              ? translate("files.breadcrumb.root")
              : nameOf(above)}
            current={item}
            nameOf={nameOf}
            onOpen={open}
          />
        ),
      };
    }),
  ];

  const folderItem = !atTop ? chain.data?.at(-1) : undefined;
  const segments = path.split("/").filter((part) => part !== "");
  const segmentName = (index: number) => {
    const segment = segments[index];
    if (segment === undefined) return undefined;
    const designed = index === 0 ? topNameKey(segment) : null;
    return designed === null ? segment : translate(designed);
  };
  const namedTop = (segment: string) => {
    const designed = topNameKey(segment);
    return designed === null ? undefined : translate(designed);
  };
  const folderTitle = folderItem === undefined
    ? segmentName(segments.length - 1) ?? translate("files.title")
    : nameOf(folderItem);
  const parentSegment = segments.length > 1
    ? segments.length === 2
      ? namedTop(segments[0] ?? "")
      : segmentName(segments.length - 2)
    : undefined;
  const parentLabel = chainItems.length > 0
    ? crumbs.at(-2)?.label
    : chain.data === undefined
    ? parentSegment
    : undefined;

  const failed = atTop ? roots.isError : chain.isError || entries.isError;
  const refuses = useAccessRefusal();
  const refused = failed &&
    refuses(atTop ? roots.error : chain.error ?? entries.error);
  const retry = () => {
    if (atTop) void roots.refetch();
    else if (chain.isError) void chain.refetch();
    else void entries.refetch();
  };
  const loading = atTop
    ? roots.isPending
    : chain.isPending || (folder !== null && entries.isPending);
  const missing = !atTop && chain.isSuccess && chain.data === null;
  const rows = atTop
    ? roots.data?.items ?? []
    : entries.data?.pages.flatMap((page) => page.items) ?? [];
  const totalsPending = !atTop &&
    rows.some((row) => row.kind === "folder" && !totalsKnown(row));
  const { refetch: refetchEntries, isFetching: entriesFetching } = entries;
  useEffect(() => {
    setRecount(0);
  }, [folder?.id, order.sort, order.direction]);
  useEffect(() => {
    if (!totalsPending || recount >= FOLDER_COUNT_ATTEMPTS || entriesFetching) {
      return;
    }
    const timer = setTimeout(() => {
      setRecount((attempts) => attempts + 1);
      void refetchEntries();
    }, 1500);
    return () => clearTimeout(timer);
  }, [totalsPending, recount, entriesFetching, refetchEntries]);
  const fileRows = rows.filter((row) => row.kind === "file");
  const selected = search.file === undefined
    ? null
    : rows.find((row) => row.id === search.file && row.kind === "file") ??
      null;
  // A link to a file past the first page: page the folder until it turns up.
  const wanted = search.file !== undefined && selected === null && !atTop;
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = entries;
  useEffect(() => {
    if (wanted && hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [wanted, hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  const fileMissing = search.file !== undefined && selected === null &&
    !searching && !loading &&
    (atTop || (entries.isSuccess && !entries.hasNextPage));
  const fileFinding = wanted && !fileMissing && !searching && !loading &&
    !entries.isError;
  const filePage = selected !== null && !searching;
  const pasteInto = filePage ? null : dropFiles;
  useEffect(() => {
    if (pasteInto === null) return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea") !== null)
      ) return;
      const files = [...(event.clipboardData?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      pasteInto(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [pasteInto]);
  const position = selected === null
    ? -1
    : fileRows.findIndex((row) => row.id === selected.id);
  const stepTo = (target: StorageFolderItem | undefined) => {
    if (target !== undefined) {
      setSearch({ file: target.id, tab: undefined, version: undefined });
    }
  };
  const pager = selected !== null && position >= 0 && fileRows.length > 1
    ? {
      index: position + 1,
      count: fileRows.length,
      onPrevious: position > 0
        ? () => stepTo(fileRows[position - 1])
        : undefined,
      onNext: position < fileRows.length - 1
        ? () => stepTo(fileRows[position + 1])
        : undefined,
    }
    : undefined;
  const shownIds = new Set(searching ? [] : rows.map((row) => row.id));
  const waiting = uploadList.filter((upload) =>
    upload.folderId === folder?.id &&
    !(upload.state.step === "saved" && shownIds.has(upload.state.fileId))
  );
  const emptyFolder = !atTop && !loading && !failed && !missing && !searching &&
    !filePage && rows.length === 0 && waiting.length === 0;
  const replaceable = selected === null || selected.artifactId !== null ||
      selected.version === undefined
    ? null
    : { path: selected.path, version: selected.version };
  const newVersion = addable === null || replaceable === null
    ? undefined
    : () =>
      chooseFiles({ multiple: false }, (files) =>
        addable.uploads.add(files, {
          kind: "nextVersion",
          folderId: addable.folder.id,
          path: replaceable.path,
          replacing: replaceable.version,
        }));
  const detailsPanel = selected === null ? null : (
    <FileDetails
      file={selected}
      changes={entryActions(selected, changes.admin)}
      onChange={(action) => changes.act(selected, nameOf(selected), action)}
      location={[...(chain.data ?? []), selected].map(nameOf).join(" / ")}
      onNewVersion={newVersion}
      uploadRows={filePage && uploads !== null
        ? (
          <UploadList
            items={waiting.filter((upload) =>
              upload.replaces === selected.path
            )}
            uploads={uploads}
          />
        )
        : null}
      pager={pager}
      backLabel={translate("files.back", {
        name: (chain.data?.at(-1) ? nameOf(chain.data.at(-1)!) : "") ||
          translate("files.breadcrumb.root"),
      })}
      tab={tab}
      revision={search.version}
      onRevision={(next) => setSearch({ version: next })}
      onTab={(next) =>
        setSearch({ tab: next === "details" ? undefined : next })}
      onClose={() =>
        setSearch({
          file: undefined,
          tab: undefined,
          version: undefined,
        })}
    />
  );

  const shownCrumbs = filePage && selected !== null
    ? [...crumbs, { label: nameOf(selected) }]
    : crumbs;

  if (refused) {
    return (
      <>
        <ShellActiveNavigation id="files" />
        <div className="flex flex-col gap-6" data-testid="files-page">
          <PageTitle
            className={phone ? "[&_h1]:sr-only" : undefined}
            title={translate("files.title")}
            subtitle={translate("files.description")}
          />
          <NoAccess page={translate("files.title")} />
        </div>
      </>
    );
  }

  const insideCards = atTop || filePage || phone || searching || missing ||
      failed || roots.data === undefined
    ? null
    : (
      <FolderCards
        items={roots.data.items.filter((item) =>
          !isOtherRoot(item) || path === item.path ||
          path.startsWith(item.path + "/")
        )}
        label={translate("files.folders.title")}
        current={path}
        nameOf={nameOf}
      />
    );
  const top = (
    <>
      {insideCards}
      {atTop || filePage || !phone || missing ? null : (
        <InlineLink
          href={crumbs.at(-2)?.href ?? "/files"}
          className="inline-flex items-center gap-1 self-start text-sm text-muted-foreground no-underline hover:text-foreground pointer-coarse:min-h-11"
          onClick={(event) => {
            event.preventDefault();
            if (crumbs.length > 2) {
              void navigate({
                to: "/files/$",
                params: {
                  _splat: (crumbs.at(-2)?.href ?? "").slice(
                    "/files/".length,
                  ),
                },
              });
            } else {
              void navigate({ to: "/files" });
            }
          }}
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          {translate("files.back", {
            name: parentLabel ?? translate("files.breadcrumb.root"),
          })}
        </InlineLink>
      )}
      {filePage ? null : (
        <PageTitle
          className={phone && atTop ? "[&_h1]:sr-only" : undefined}
          title={atTop ? translate("files.title") : folderTitle}
          subtitle={atTop ? translate("files.description") : undefined}
          actions={phone && !emptyFolder ? folderActions("") : undefined}
        />
      )}
      {filePage || missing || emptyFolder ? null : (
        <FileSearchControls
          state={searchState}
          atTop={atTop}
          trailing={phone && !atTop
            ? <PhoneSortMenu order={order} onChange={changeOrder} />
            : undefined}
          onChange={(next) =>
            setSearch({
              q: next.q,
              type: next.type,
              kind: next.kind,
              by: next.by,
              fact: next.fact,
              in: next.everywhere && !atTop ? "all" : undefined,
              file: undefined,
              tab: undefined,
              version: undefined,
            })}
        />
      )}
      {fileMissing
        ? (
          <Notice tone="information">
            {translate("files.file.missing")}
          </Notice>
        )
        : fileFinding
        ? (
          <LoadingArea>
            <p className="m-0 text-sm text-muted-foreground" role="status">
              {translate("files.file.finding")}
            </p>
          </LoadingArea>
        )
        : null}
    </>
  );
  const sortId = order.sort === "modified" ? "changed" : order.sort;
  const sortDirection = order.direction === "asc" ? "ascending" : "descending";
  const columns: FileColumn[] = [
    {
      id: "name",
      sortable: true,
      header: translate("files.table.name"),
      cell: (row) => (
        <span className="flex min-w-0 items-center gap-2">
          {named(row)}
          {savedBadge(row)}
        </span>
      ),
    },
    {
      id: "kind",
      widthClass: "w-[20%]",
      header: translate("files.table.kind"),
      cell: (row) => itemKindText(row, translate),
    },
    ...(rows.some((row) =>
        row.durationMs !== null && row.durationMs !== undefined
      )
      ? [{
        id: "duration",
        widthClass: "w-24",
        nowrap: true,
        header: translate("files.table.duration"),
        cell: (row: StorageFolderItem) =>
          row.durationMs === null || row.durationMs === undefined
            ? ""
            : durationText(row.durationMs),
      }]
      : []),
    ...(rows.some((row) =>
        row.madeByStepKey !== null && row.madeByStepKey !== undefined
      )
      ? [{
        id: "step",
        widthClass: "w-48",
        header: translate("files.table.step"),
        cell: (row: StorageFolderItem) =>
          row.madeByStepKey === null || row.madeByStepKey === undefined
            ? ""
            : unplacedStepTitle(translate, row.madeByStepKey),
      }]
      : []),
    {
      id: "size",
      sortable: true,
      widthClass: "w-[20%]",
      align: "end",
      header: translate("files.table.size"),
      cell: size,
    },
    {
      id: "changed",
      sortable: true,
      widthClass: "w-36",
      nowrap: true,
      header: translate("files.table.changed"),
      cell: (row) =>
        formatDate(new Date(row.updatedAt), locale, {
          dateStyle: "medium",
          timeZone,
        }),
    },
    {
      id: "actions",
      widthClass: "w-16",
      align: "end",
      header: (
        <span className="sr-only">{translate("files.table.actions")}</span>
      ),
      cell: rowMenu,
    },
  ];
  const emptyDescription = segments[0] === "trash"
    ? translate("files.empty.trashDescription")
    : dropFiles === null
    ? translate("files.empty.description")
    : undefined;
  const emptyActions = folderActions("-empty");
  const listPane = (
    <DropArea
      onFiles={filePage ? null : dropFiles}
      hint={translate("files.drop.hint", { folder: folderTitle })}
    >
      {filePage || uploads === null
        ? null
        : <UploadList items={waiting} uploads={uploads} />}
      {searching
        ? (
          <FileSearchResults
            state={searchState}
            folderPath={path}
            onOpen={(hit) => {
              const target = libraryItemTarget(hit);
              if (target !== null) {
                void navigate(target);
                return;
              }
              const parent = hit.path.slice(0, hit.path.lastIndexOf("/"));
              void navigate({
                to: "/files/$",
                params: { _splat: parent.slice(1) },
                search: hit.entryId !== null && hit.source === "files"
                  ? { file: hit.entryId }
                  : {},
              });
            }}
          />
        )
        : missing
        ? (
          <NothingHereState
            scene="not-found"
            title={translate("files.notFound.title")}
            description={translate("files.notFound.description")}
            action={{
              label: translate("files.notFound.action"),
              onClick: goTop,
            }}
          />
        )
        : failed
        ? (
          <LoadFailedState
            title={translate("files.error")}
            action={{ label: translate("files.retry"), onClick: retry }}
          />
        )
        : loading
        ? (
          <LoadingArea
            page
            offlineMessage={translate("shell.states.areaOfflineFiles")}
          >
            <div
              aria-busy="true"
              aria-label={translate("files.loading")}
              data-testid="files-loading"
              className="flex flex-col gap-2"
              role="status"
            >
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          </LoadingArea>
        )
        : detailsPanel !== null
        ? detailsPanel
        : atTop
        ? (
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-4">
              <h2 className="m-0 text-base font-medium">
                {translate("files.folders.title")}
              </h2>
              <FolderCards
                items={splitRoots(rows).main}
                label={translate("files.folders.title")}
                current={null}
                nameOf={nameOf}
              />
            </div>
            {splitRoots(rows).other.length === 0
              ? null
              : (
                <div className="flex flex-col gap-4">
                  <h2 className="m-0 text-base font-medium">
                    {translate("files.folders.other")}
                  </h2>
                  <FolderCards
                    items={splitRoots(rows).other}
                    label={translate("files.folders.other")}
                    current={null}
                    nameOf={nameOf}
                  />
                </div>
              )}
          </div>
        )
        : rows.length === 0
        ? waiting.length > 0
          ? null
          : (
            <Empty data-state="empty" className="gap-4 p-8">
              <EmptyHeader>
                <h2 className="m-0 text-lg font-medium tracking-tight text-foreground">
                  {translate("files.empty.title")}
                </h2>
                {emptyDescription === undefined
                  ? null
                  : <EmptyDescription>{emptyDescription}</EmptyDescription>}
              </EmptyHeader>
              {emptyActions === undefined
                ? null
                : <EmptyContent>{emptyActions}</EmptyContent>}
            </Empty>
          )
        : (
          <div className="flex flex-col gap-4">
            {rowActionFailed
              ? (
                <Notice tone="error">
                  {translate("files.action.downloadFailed")}
                </Notice>
              )
              : null}
            {phone
              ? (
                <div
                  className="flex flex-col divide-y"
                  role="list"
                  aria-label={translate("files.table.caption")}
                >
                  {rows.map((row) => (
                    <div
                      key={row.id}
                      role="listitem"
                      data-entry-id={row.id}
                    >
                      <article
                        data-slot="stacked-row"
                        className="flex min-w-0 items-start gap-3 py-3"
                      >
                        {poster(row)}
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex min-w-0 items-start justify-between gap-2">
                            <span className="line-clamp-2 min-w-0 text-sm font-medium break-words">
                              {name(row)}
                            </span>
                            <span className="flex shrink-0 items-center gap-2">
                              {savedBadge(row)}
                              {rowMenu(row)}
                            </span>
                          </div>
                          <p
                            data-slot="row-details"
                            className="m-0 text-xs text-muted-foreground"
                          >
                            {phoneLine(row)}
                          </p>
                        </div>
                      </article>
                    </div>
                  ))}
                </div>
              )
              : (
                <div className="min-w-0 overflow-x-auto">
                  <table className="w-full table-fixed border-collapse text-sm">
                    <caption className="sr-only">
                      {translate("files.table.caption")}
                    </caption>
                    <colgroup>
                      {columns.map((column) => (
                        <col
                          key={column.id}
                          className={column.widthClass}
                        />
                      ))}
                    </colgroup>
                    <thead>
                      <tr className="border-b">
                        {columns.map((column) => (
                          <th
                            key={column.id}
                            scope="col"
                            aria-sort={sortId === column.id
                              ? sortDirection
                              : undefined}
                            className={cn(
                              "h-10 px-2 font-medium text-muted-foreground",
                              column.align === "end"
                                ? "text-right"
                                : "text-left",
                            )}
                          >
                            {column.sortable === true
                              ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="cursor-pointer rounded-sm hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                                  onClick={() =>
                                    changeOrder(
                                      nextOrder(
                                        order,
                                        column.id === "changed"
                                          ? "modified"
                                          : column.id as FolderSortColumn,
                                      ),
                                    )}
                                >
                                  {column.header}
                                </Button>
                              )
                              : column.header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr
                          key={row.id}
                          data-entry-id={row.id}
                          className="border-b hover:bg-muted/50"
                        >
                          {columns.map((column) => (
                            <td
                              key={column.id}
                              className={cn(
                                "min-w-0 truncate px-2 py-2 align-middle",
                                column.align === "end" ? "text-right" : null,
                                column.nowrap === true
                                  ? "whitespace-nowrap"
                                  : null,
                              )}
                            >
                              {column.cell(row)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            {!atTop && entries.isFetchNextPageError
              ? (
                <Notice tone="error">
                  {translate("files.loadMoreError")}
                </Notice>
              )
              : null}
            {!atTop && entries.hasNextPage
              ? (
                <Button
                  variant="outline"
                  className="self-start pointer-coarse:h-11"
                  disabled={entries.isFetchingNextPage}
                  onClick={() => void entries.fetchNextPage()}
                >
                  {entries.isFetchingNextPage
                    ? translate("files.loadingMore")
                    : entries.isFetchNextPageError
                    ? translate("files.retry")
                    : translate("files.loadMore")}
                </Button>
              )
              : null}
          </div>
        )}
    </DropArea>
  );
  return (
    <>
      <ShellActiveNavigation id="files" />
      {filePage || phone || emptyFolder ? null : (
        <ShellSlot name="actions">
          {folderActions("")}
        </ShellSlot>
      )}
      {phone ? null : (
        <ShellSlot name="breadcrumbs">
          <Breadcrumb aria-label={translate("files.breadcrumb")}>
            <BreadcrumbList>
              {shownCrumbs.map((
                crumb: Readonly<
                  { label: string; href?: string; menu?: ReactNode }
                >,
                index,
              ) => {
                const last = index === shownCrumbs.length - 1;
                return [
                  index === 0
                    ? null
                    : <BreadcrumbSeparator key={`separator-${index}`} />,
                  <BreadcrumbItem key={index}>
                    {last || crumb.href === undefined
                      ? (
                        <span
                          aria-current={last ? "page" : undefined}
                          className={last ? "text-foreground" : undefined}
                        >
                          {crumb.label}
                        </span>
                      )
                      : (
                        <BreadcrumbLink href={crumb.href}>
                          {crumb.label}
                        </BreadcrumbLink>
                      )}
                    {crumb.menu}
                  </BreadcrumbItem>,
                ];
              })}
            </BreadcrumbList>
          </Breadcrumb>
        </ShellSlot>
      )}
      <div
        className="flex flex-col gap-6"
        data-testid="files-page"
        onKeyDown={folderKeys({ atTop, goUp })}
      >
        {top}
        {listPane}
      </div>
      {changes.view}
    </>
  );
}
