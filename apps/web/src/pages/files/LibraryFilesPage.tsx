import { Fragment } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { formatDate } from "@bakery/i18n";
import type { LibraryEntry } from "../../api/client.ts";
import { ChevronLeftIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Notice } from "../../components/page-layout.tsx";
import { PageHero } from "@/components/ui/page-hero";
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  NoAccessState,
} from "@/components/ui/list-state";
import { useBakeryApi } from "../../api/context.tsx";
import { fileLibraryEntriesQueryOptions } from "../../api/query.ts";
import { leaveDeadEnd } from "../../app/dead-end.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { useAccessRefusal } from "../../app/no-access.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { ShellActiveNavigation } from "../../shell/shell-slots.tsx";
import {
  FileSearchControls,
  FileSearchResults,
  isSearching,
  libraryItemTarget,
  MEDIA_GROUPS,
  type MediaGroup,
  type SearchState,
} from "./FileSearch.tsx";
import { filesHref, kindText } from "./files-state.ts";

export function isLibraryPath(path: string): boolean {
  return path === "/library" || path.startsWith("/library/");
}

const SECTIONS = [
  "workflows",
  "agents",
  "skills",
  "kinds",
  "packages",
] as const;
type Section = typeof SECTIONS[number];
const isSection = (value: string | undefined): value is Section =>
  (SECTIONS as readonly string[]).includes(value ?? "");

export function LibraryFilesPage({ path }: { readonly path: string }) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const phone = useShellViewport() === "phone";
  const { translate, locale, timeZone } = useI18n();
  const list = useInfiniteQuery(
    fileLibraryEntriesQueryOptions(api, scope, path),
  );
  const refuses = useAccessRefusal();
  const search = useSearch({ strict: false }) as {
    q?: string;
    type?: MediaGroup;
    kind?: string;
    by?: string;
    fact?: string;
    in?: "all";
  };
  const searchState: SearchState = {
    q: search.q ?? "",
    type: search.type !== undefined &&
        (MEDIA_GROUPS as readonly string[]).includes(search.type)
      ? search.type
      : undefined,
    kind: search.kind,
    by: search.by,
    fact: search.fact,
    everywhere: search.in === "all",
  };
  const searching = isSearching(searchState);
  const setSearch = (next: SearchState) => {
    const query: {
      q?: string;
      type?: MediaGroup;
      kind?: string;
      by?: string;
      fact?: string;
      in?: "all";
    } = {};
    if (next.q !== "") query.q = next.q;
    if (next.type !== undefined) query.type = next.type;
    if (next.kind !== undefined) query.kind = next.kind;
    if (next.by !== undefined) query.by = next.by;
    if (next.fact !== undefined) query.fact = next.fact;
    if (next.everywhere) query.in = "all";
    void navigate({
      to: "/files/$",
      params: { _splat: path.slice(1) },
      search: query,
      replace: true,
    });
  };
  const rows: readonly LibraryEntry[] =
    list.data?.pages.flatMap((page) => page.items) ?? [];
  const section = path.split("/")[2];
  const sectionName = (value: string) =>
    isSection(value)
      ? translate(`files.library.section.${value}` as never)
      : value;
  const what = section === "agents"
    ? translate("files.library.what.agent")
    : section === "workflows"
    ? translate("files.library.what.workflow")
    : translate("files.library.what.item");
  const crumbs = [
    { label: translate("files.breadcrumb.root"), href: "/files" },
    section === undefined
      ? { label: translate("files.library.name") }
      : { label: translate("files.library.name"), href: "/files/library" },
    ...(section === undefined ? [] : [{ label: sectionName(section) }]),
  ];
  const back = crumbs.at(-2) ?? crumbs[0]!;
  const goTo = (href: string) => {
    if (href === "/files") {
      void navigate({ to: "/files" });
      return;
    }
    void navigate({
      to: "/files/$",
      params: { _splat: href.slice("/files/".length) },
    });
  };
  const kindName = (entry: LibraryEntry) =>
    entry.type === "folder"
      ? translate("files.kind.folder")
      : entry.kind === null
      ? translate("files.kind.none")
      : kindText(entry.kind, translate);
  const added = (entry: LibraryEntry) =>
    entry.createdAt === null
      ? translate("files.size.none")
      : formatDate(new Date(entry.createdAt), locale, {
        dateStyle: "medium",
        timeZone,
      });
  const name = (entry: LibraryEntry) =>
    entry.type === "folder"
      ? (
        <InlineLink
          className="text-foreground no-underline hover:underline"
          href={filesHref(entry.path)}
          data-name="true"
          onClick={(event) => {
            event.preventDefault();
            void navigate({
              to: "/files/$",
              params: { _splat: entry.path.slice(1) },
            });
          }}
        >
          {sectionName(entry.path.split("/").at(-1) ?? entry.name)}
        </InlineLink>
      )
      : entry.id !== null && entry.kind === "workflow"
      ? (
        <InlineLink
          className="text-foreground no-underline hover:underline"
          href={`/library/workflows/${entry.id}`}
          data-name="true"
          onClick={(event) => {
            event.preventDefault();
            void navigate({
              to: "/library/workflows/$workflowId",
              params: { workflowId: entry.id! },
            });
          }}
        >
          {entry.name}
        </InlineLink>
      )
      : entry.id !== null && entry.kind === "agent"
      ? (
        <InlineLink
          className="text-foreground no-underline hover:underline"
          href={`/library/agents/${entry.id}`}
          data-name="true"
          onClick={(event) => {
            event.preventDefault();
            void navigate({
              to: "/library/agents/$agentId",
              params: { agentId: entry.id! },
            });
          }}
        >
          {entry.name}
        </InlineLink>
      )
      : <span className="text-sm">{entry.name}</span>;
  const refused = list.isError && refuses(list.error);
  const missing = list.isError && list.error.kind === "problem" &&
    list.error.problem.status === 404;

  if (refused) {
    return (
      <>
        <ShellActiveNavigation id="files" />
        <div className="flex flex-col gap-6" data-testid="files-page">
          <div className={phone ? "sr-only" : undefined}>
            <PageHero
              lead={translate("files.description")}
              title={translate("files.title")}
            />
          </div>
          <div data-testid="no-access">
            <NoAccessState
              body={translate("shell.states.noAccessDescription")}
              title={translate("shell.states.noAccessTitle", {
                page: translate("files.title"),
              })}
            />
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <ShellActiveNavigation id="files" />
      <div className="flex flex-col gap-6" data-testid="files-page">
        <div className={phone ? "sr-only" : undefined}>
          <PageHero
            lead={translate("files.description")}
            title={translate("files.title")}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {phone
            ? (
              <InlineLink
                className="inline-flex min-h-11 items-center gap-1 text-sm no-underline hover:underline"
                href={back.href ?? "/files"}
                onClick={(event) => {
                  event.preventDefault();
                  goTo(back.href ?? "/files");
                }}
              >
                <ChevronLeftIcon aria-hidden="true" className="size-4" />
                {translate("files.back", { name: back.label })}
              </InlineLink>
            )
            : (
              <Breadcrumb aria-label={translate("files.breadcrumb")}>
                <BreadcrumbList>
                  {crumbs.map((crumb, index) => (
                    <Fragment key={index}>
                      {index === 0 ? null : <BreadcrumbSeparator />}
                      <BreadcrumbItem>
                        {index === crumbs.length - 1 ||
                            crumb.href === undefined
                          ? (
                            <span
                              className="text-foreground"
                              aria-current={index === crumbs.length - 1
                                ? "page"
                                : undefined}
                            >
                              {crumb.label}
                            </span>
                          )
                          : (
                            <BreadcrumbLink href={crumb.href}>
                              {crumb.label}
                            </BreadcrumbLink>
                          )}
                      </BreadcrumbItem>
                    </Fragment>
                  ))}
                </BreadcrumbList>
              </Breadcrumb>
            )}
          <Badge variant="secondary">
            {translate("files.library.readOnly")}
          </Badge>
        </div>
        <FileSearchControls
          state={searchState}
          atTop={false}
          onChange={setSearch}
        />
        <Notice
          tone="information"
          action={
            <Button
              variant="outline"
              className="pointer-coarse:h-11"
              onClick={() => void navigate({ to: "/library" })}
            >
              {translate("files.library.open")}
            </Button>
          }
        >
          <p className="m-0 text-sm">
            <strong>{translate("files.library.notice.title")}</strong>{" "}
            {section === "workflows" || section === "agents"
              ? translate("files.library.notice.open", { what })
              : translate("files.library.notice.other")}
          </p>
        </Notice>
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
                });
              }}
            />
          )
          : missing
          ? (
            <EmptyState
              action={
                <Button
                  onClick={() => void navigate(leaveDeadEnd({ to: "/files" }))}
                  variant="outline"
                >
                  {translate("files.notFound.action")}
                </Button>
              }
              body={translate("files.notFound.description")}
              title={translate("files.notFound.title")}
            />
          )
          : list.isError
          ? (
            <ErrorState
              body={translate("files.errorBody")}
              onRetry={() => void list.refetch()}
              retryLabel={translate("files.retry")}
              title={translate("files.error")}
            />
          )
          : list.isPending
          ? (
            <LoadingArea page>
              <LoadingRows label={translate("files.loading")} />
            </LoadingArea>
          )
          : rows.length === 0
          ? (
            <EmptyState
              body={translate("files.empty.description")}
              title={translate("files.empty.title")}
            />
          )
          : (
            <div className="flex flex-col gap-4">
              {phone
                ? (
                  <ul
                    className="m-0 flex list-none flex-col divide-y divide-border p-0"
                    aria-label={translate("files.table.caption")}
                  >
                    {rows.map((entry) => (
                      <li
                        key={entry.path}
                        className="flex min-w-0 flex-col gap-1 py-3"
                      >
                        <div className="min-w-0 text-sm font-medium break-words">
                          {name(entry)}
                        </div>
                        <p className="m-0 text-xs text-muted-foreground">
                          {[
                            kindName(entry),
                            entry.createdAt === null
                              ? ""
                              : translate("files.library.addedOn", {
                                date: added(entry),
                              }),
                          ].filter((part) => part !== "").join(" · ")}
                        </p>
                      </li>
                    ))}
                  </ul>
                )
                : (
                  <table className="w-full border-collapse text-sm">
                    <caption className="sr-only">
                      {translate("files.table.caption")}
                    </caption>
                    <thead>
                      <tr className="border-b border-border text-left text-muted-foreground">
                        <th
                          scope="col"
                          className="w-[46%] py-2 pr-4 font-medium"
                        >
                          {translate("files.table.name")}
                        </th>
                        <th scope="col" className="py-2 pr-4 font-medium">
                          {translate("files.table.kind")}
                        </th>
                        <th scope="col" className="py-2 font-medium">
                          {translate("files.library.added")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((entry) => (
                        <tr
                          key={entry.path}
                          className="border-b border-border last:border-b-0"
                        >
                          <td className="py-2 pr-4">{name(entry)}</td>
                          <td className="py-2 pr-4">{kindName(entry)}</td>
                          <td className="py-2">{added(entry)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              {list.hasNextPage
                ? (
                  <Button
                    variant="outline"
                    className="self-start pointer-coarse:h-11"
                    disabled={list.isFetchingNextPage}
                    onClick={() => void list.fetchNextPage()}
                  >
                    {list.isFetchingNextPage
                      ? translate("files.loadingMore")
                      : translate("files.loadMore")}
                  </Button>
                )
                : null}
            </div>
          )}
      </div>
    </>
  );
}
