import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import type {
  TaskListGroup,
  TaskListItem,
} from "@/components/task-list/task-list";
import { useBakeryApi } from "../../api/context.tsx";
import {
  repositoriesAllQueryOptions,
  tasksPagesQueryOptions,
} from "../../api/query.ts";
import { useConnectivity } from "../../app/connectivity.ts";
import { useAccessRefusal } from "../../app/no-access.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import type { OrganizationScopeRestore } from "../../app/restore-organization.ts";
import { useSession } from "../../app/session-context.tsx";
import { useDebounced } from "../../app/use-debounced.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { scopeFailureState } from "../scope-failure.ts";
import { relativeTime } from "../session-thread-model.ts";
import {
  LEGACY_KEYS,
  leavesAddress,
  WORK_VIEWS,
  type WorkSearch,
  workSearch,
  type WorkView,
} from "../work-address.ts";
import { useKeptScroll } from "../work-scroll.ts";
import { STAGE_ROWS, stageOf } from "./rows.ts";

const PAGE_SIZE: Record<WorkView, number> = {
  needs_you: 100,
  working: 100,
  done: 25,
};
const REFRESH_MS = 30_000;
const SEARCH_SETTLE_MS = 250;

function useTaskPages(
  view: WorkView,
  filters: { search?: string; creator?: "me"; repositoryId?: string },
  enabled: boolean,
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  return useInfiniteQuery({
    ...tasksPagesQueryOptions(api, scope, {
      ...filters,
      view,
      limit: PAGE_SIZE[view],
    }),
    enabled: enabled && scope.organizationId !== null,
    placeholderData: (previous) => previous,
    refetchInterval: REFRESH_MS,
  });
}

function useSearchAddress() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const address = workSearch(rawSearch);
  const write = (next: Partial<WorkSearch> & Record<string, unknown>) =>
    void navigate({
      to: pathname,
      search: ((previous: Record<string, unknown>) => ({
        ...previous,
        ...next,
      })) as never,
      replace: true,
    });
  const [search, setSearch] = useState(address.q ?? "");
  const writtenTerms = useRef<(string | undefined)[]>([]);
  useEffect(() => {
    const own = writtenTerms.current.indexOf(address.q);
    if (own >= 0) {
      writtenTerms.current.splice(0, own + 1);
      return;
    }
    writtenTerms.current = [];
    setSearch(address.q ?? "");
  }, [address.q]);
  const onSearch = (value: string) => {
    const term = value || undefined;
    setSearch(value);
    writtenTerms.current.push(term);
    write({ q: term });
  };
  useEffect(() => {
    if (!leavesAddress(rawSearch)) return;
    write({
      q: address.q,
      view: address.view,
      mine: address.mine,
      repository: address.repository,
      ...Object.fromEntries(LEGACY_KEYS.map((key) => [key, undefined])),
    });
  }, [
    rawSearch.q,
    rawSearch.view,
    rawSearch.mine,
    rawSearch.repository,
    ...LEGACY_KEYS.map((key) => rawSearch[key]),
  ]);
  return { address, search, onSearch, write };
}

export type TaskListToolbar = Readonly<{
  search: string;
  onSearch: (value: string) => void;
  view: WorkView | "all";
  onView: (view: WorkView | "all") => void;
  mine: boolean;
  onMine: (mine: boolean) => void;
  repository?: string;
  onRepository: (repository: string | undefined) => void;
  repositories: readonly Readonly<{ id: string; name: string }>[];
  counts: Readonly<Partial<Record<WorkView, string>>>;
}>;

export type TaskListOlder = Readonly<{ busy: boolean; onClick: () => void }>;

export function useTaskList(scopeRestore: OrganizationScopeRestore) {
  const { translate: t, locale } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const principalId = useSession().identity?.principalId;
  const entryKey = useLocation({
    select: (location) => (location.state as { __TSR_key?: string }).__TSR_key,
  });
  const { address, search, onSearch, write } = useSearchAddress();
  const term = useDebounced(address.q, SEARCH_SETTLE_MS);
  const view: WorkView | "all" = address.view ?? "all";
  const filters = {
    search: term,
    ...(address.mine ? { creator: "me" as const } : {}),
    ...(address.repository ? { repositoryId: address.repository } : {}),
  };
  const pages: Record<WorkView, ReturnType<typeof useTaskPages>> = {
    needs_you: useTaskPages("needs_you", filters, true),
    working: useTaskPages("working", filters, true),
    done: useTaskPages("done", filters, view === "all" || view === "done"),
  };
  const shown = view === "all" ? WORK_VIEWS : [view];
  const read = shown.map((id) => pages[id]);
  const counted = WORK_VIEWS.filter((id) => shown.includes(id) || id !== "done")
    .map((id) => pages[id]);
  const connectivity = useConnectivity({
    refetch: scope.organizationId !== null
      ? () => Promise.all(counted.map((query) => query.refetch()))
      : undefined,
    refetching: counted.some((query) => query.isFetching),
    dataUpdatedAt: Math.min(...counted.map((query) => query.dataUpdatedAt)),
  });
  const repositories = useQuery({
    ...repositoriesAllQueryOptions(api, scope),
    enabled: scope.organizationId !== null,
  });
  const refuses = useAccessRefusal();
  const errors = read.filter((query) => query.isError);
  const scopeFailure = scopeFailureState(scope, scopeRestore);
  const forbidden = scopeFailure === "forbidden" ||
    errors.some((query) => refuses(query.error));
  const unread = read.some((query) => query.data === undefined);
  const filtered = !!address.q || !!term || !!address.mine ||
    !!address.repository ||
    view !== "all";
  const itemsOf = (id: WorkView) =>
    pages[id].data?.pages.flatMap((page) => page.items) ?? [];
  const none = shown.every((id) => itemsOf(id).length === 0);
  const firstUse = !unread && none && !filtered &&
    !read.some((query) => query.isPlaceholderData);
  const state = scopeFailure !== null
    ? scopeFailure
    : forbidden
    ? "forbidden"
    : errors.length > 0
    ? "error"
    : connectivity !== "online"
    ? connectivity
    : unread
    ? "loading"
    : firstUse
    ? "empty"
    : "ready";
  useKeptScroll(entryKey, state === "ready");

  const repositoryNames = new Map(
    (repositories.data ?? []).map((repository) => [
      repository.id,
      `${repository.owner}/${repository.name}`,
    ]),
  );
  const now = new Date();
  const rowOf = (
    task: ReturnType<typeof itemsOf>[number],
  ): TaskListItem => {
    const stage = stageOf(task);
    return {
      id: task.id,
      href: `/tasks/${task.id}`,
      title: task.title,
      repository: task.repositoryId === null
        ? undefined
        : repositoryNames.get(task.repositoryId),
      startedBy: task.createdBy === principalId
        ? t("tasks.list.startedByYou")
        : task.createdByName,
      status: t(`tasks.list.status.${stage}`),
      ...STAGE_ROWS[stage],
      time: relativeTime(task.createdAt, locale, now).label,
      dateTime: task.createdAt,
    };
  };
  const countOf = (id: WorkView) =>
    pages[id].data === undefined
      ? undefined
      : `${itemsOf(id).length}${pages[id].hasNextPage ? "+" : ""}`;
  const groups: TaskListGroup[] = unread ? [] : shown.flatMap((id) => {
    const items = itemsOf(id);
    const ended = id === "done" && view === "all";
    return items.length === 0 ? [] : [{
      id,
      title: t(ended ? "tasks.list.ended" : `tasks.list.view.${id}`),
      count: countOf(id) ?? "",
      folded: ended,
      items: items.map(rowOf),
    }];
  });
  const more = shown.map((id) => pages[id]).filter((query) =>
    query.hasNextPage
  );
  const open = (
    event: MouseEvent<HTMLAnchorElement>,
    item: TaskListItem,
  ) => {
    if (
      event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey
    ) return;
    event.preventDefault();
    void navigate({ to: "/tasks/$taskId", params: { taskId: item.id } });
  };

  const online = connectivity === "online";
  const broken = state === "error" || state === "forbidden" ||
    scopeFailure !== null;
  return {
    state,
    broken,
    unread,
    none,
    filtered,
    firstUse,
    groups: broken ? [] : groups,
    open,
    view,
    term,
    refreshing: read.some((query) => query.isPlaceholderData),
    shown: shown.map((id) => itemsOf(id).length).reduce((a, b) => a + b, 0),
    retrying: read.some((query) => query.isFetching),
    retry: scopeFailure !== null
      ? scopeRestore.retry
      : () => void Promise.all(errors.map((query) => query.refetch())),
    older: (!broken && !unread && online && more.length > 0
      ? {
        busy: more.some((query) => query.isFetchingNextPage),
        onClick: () =>
          void Promise.all(more.map((query) => query.fetchNextPage())),
      }
      : undefined) satisfies TaskListOlder | undefined,
    toolbar: {
      search,
      onSearch,
      view,
      onView: (next: WorkView | "all") =>
        write({ view: next === "all" ? undefined : next }),
      mine: !!address.mine,
      onMine: (mine: boolean) => write({ mine: mine ? true : undefined }),
      repository: address.repository,
      onRepository: (repository: string | undefined) => write({ repository }),
      repositories: [...repositoryNames].map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, locale)),
      counts: {
        needs_you: countOf("needs_you"),
        working: countOf("working"),
      },
    } satisfies TaskListToolbar,
  };
}
