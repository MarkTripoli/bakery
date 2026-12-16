import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { formatNumber } from "@bakery/i18n";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { InlineLink } from "@/components/ui/inline-link";
import { HelpTip } from "../../components/help-tip.tsx";
import { Notice } from "../../components/page-layout.tsx";
import { NothingHereState } from "../../components/states.tsx";
import type { FileSearchHit } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  fileFactsQueryOptions,
  fileKindsQueryOptions,
  fileSearchQueryOptions,
  organizationPeopleQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import {
  kindText,
  searchPlace,
  sentenceCased,
  sizeParts,
} from "./files-state.ts";

export const MEDIA_GROUPS = [
  "text",
  "image",
  "video",
  "audio",
  "data",
  "archive",
  "other",
] as const;
export type MediaGroup = typeof MEDIA_GROUPS[number];

const SEARCH_TEXT_LIMIT = 200;

const isOverSearchLimit = (text: string) =>
  text.trim().length > SEARCH_TEXT_LIMIT;

/** What a search asks for, as the address carries it. */
export type SearchState = {
  readonly q: string;
  readonly type: MediaGroup | undefined;
  /** A kind's name as the library lists it (`plan`), or any kind. */
  readonly kind: string | undefined;
  /** The principal who made the file, or anyone. */
  readonly by: string | undefined;
  /** One fact of the chosen kind, as `key:value`; only meaningful with a kind. */
  readonly fact: string | undefined;
  readonly everywhere: boolean;
};

/** A search runs from two letters, or as soon as a filter is set. */
export function isSearching(state: SearchState): boolean {
  return state.q.trim().length >= 2 || state.type !== undefined ||
    state.kind !== undefined || state.by !== undefined ||
    state.fact !== undefined;
}

/** A `key:value` fact split at its first colon, so a value may hold one. */
export function splitFact(
  fact: string | undefined,
): { factKey: string; factValue: string } | null {
  if (fact === undefined) return null;
  const at = fact.indexOf(":");
  if (at <= 0) return null;
  return { factKey: fact.slice(0, at), factValue: fact.slice(at + 1) };
}

/** The search field and its filters, one row; typing is settled for 250 ms. */
function FilterSelect(
  { label, help, value, onChange, options }: {
    readonly label: string;
    readonly help?: ReactNode;
    readonly value: string;
    readonly onChange: (value: string) => void;
    readonly options: readonly { value: string; label: string }[];
  },
) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <label htmlFor={id} className="text-sm font-medium">{label}</label>
        {help}
      </div>
      <NativeSelect
        id={id}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

function SearchInput(
  { label, clearLabel, placeholder, message, value, onText, onEscape }: {
    readonly label: string;
    readonly clearLabel: string;
    readonly placeholder: string;
    readonly message: string | undefined;
    readonly value: string;
    readonly onText: (text: string) => void;
    readonly onEscape: () => void;
  },
) {
  const messageId = useId();
  const input = useRef<HTMLInputElement>(null);
  const error = message !== undefined;
  return (
    <div className="flex flex-col gap-1" data-slot="search-field">
      <div className="relative">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={input}
          type="search"
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={messageId}
          placeholder={placeholder}
          value={value}
          className="pr-9 pl-8 pointer-coarse:h-11"
          onChange={(event) => onText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onEscape();
          }}
        />
        {value.length > 0
          ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={clearLabel}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 pointer-coarse:size-11"
              onClick={() => {
                onText("");
                input.current?.focus();
              }}
            >
              <XIcon aria-hidden="true" />
            </Button>
          )
          : null}
      </div>
      <div
        id={messageId}
        role={error ? "alert" : "status"}
        aria-live={error ? "assertive" : "polite"}
        aria-atomic="true"
        className="text-xs text-destructive empty:hidden"
      >
        {message}
      </div>
    </div>
  );
}

export function FileSearchControls(
  { state, atTop, onChange, trailing }: {
    readonly state: SearchState;
    readonly atTop: boolean;
    readonly onChange: (next: SearchState) => void;
    readonly trailing?: ReactNode;
  },
) {
  const { translate } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const kinds = useQuery(fileKindsQueryOptions(api, scope));
  const people = useQuery(organizationPeopleQueryOptions(api, scope));
  // Facts belong to a kind, so they are only read once a kind is chosen.
  const facts = useQuery({
    ...fileFactsQueryOptions(api, scope, state.kind ?? ""),
    enabled: state.kind !== undefined,
  });
  const kindOptions = [
    { value: "", label: translate("files.search.kind.any") },
    ...(kinds.data?.items ?? [])
      .filter((entry) => entry.type === "item")
      .map((entry) => ({
        value: entry.path.slice(entry.path.lastIndexOf("/") + 1),
        label: entry.name,
      })),
  ];
  if (
    state.kind !== undefined &&
    !kindOptions.some((option) => option.value === state.kind)
  ) {
    kindOptions.push({
      value: state.kind,
      label: kindText(state.kind, translate),
    });
  }
  const factOptions: { value: string; label: string }[] = [
    { value: "", label: translate("files.search.fact.any") },
  ];
  for (const fact of facts.data?.items ?? []) {
    const value = `${fact.key}:${fact.value}`;
    if (factOptions.some((option) => option.value === value)) continue;
    factOptions.push({
      value,
      label: translate("files.search.fact.is", {
        name: sentenceCased(fact.key),
        value: fact.value,
      }),
    });
  }
  if (
    state.fact !== undefined &&
    !factOptions.some((option) => option.value === state.fact)
  ) {
    factOptions.push({ value: state.fact, label: state.fact });
  }
  // Everyone who can have made a file, disabled accounts included: their files
  // are still there to find, so they are listed and marked, not hidden.
  const principals = people.data?.items ?? [];
  const byOptions = [
    { value: "", label: translate("files.search.by.any") },
    ...[
      ...principals.filter((item) => item.principalType === "human"),
      ...principals.filter((item) => item.principalType !== "human"),
    ].map((item) => ({
      value: item.id,
      label: item.disabledAt === null
        ? item.displayName
        : translate("files.search.by.disabled", { name: item.displayName }),
    })),
  ];
  if (
    state.by !== undefined &&
    !byOptions.some((option) => option.value === state.by)
  ) {
    // An id nobody lists (an account that is gone): a plain word, never the id.
    byOptions.push({
      value: state.by,
      label: translate("files.search.by.unknown"),
    });
  }
  const [text, setText] = useState(state.q);
  const overLimit = isOverSearchLimit(text);
  useEffect(
    () =>
      setText((current) =>
        state.q === "" && isOverSearchLimit(current) ? current : state.q
      ),
    [state.q],
  );
  // One writer for the address. Typed text is committed after a short pause;
  // any other change (a filter, Clear filters) commits the text itself and
  // cancels that pause. A timer left running would fire with the filters it saw
  // when it was armed and write them back over a change made after it, which is
  // how "Clear filters" could be undone a quarter of a second later.
  const pending = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(
    undefined,
  );
  const cancelPending = () => {
    if (pending.current === undefined) return;
    globalThis.clearTimeout(pending.current);
    pending.current = undefined;
  };
  const searchable = overLimit ? "" : text;
  useEffect(() => {
    if (searchable === state.q) return;
    pending.current = globalThis.setTimeout(() => {
      pending.current = undefined;
      onChange({ ...state, q: searchable });
    }, 250);
    return cancelPending;
  }, [searchable, state, onChange]);
  const change = (patch: Partial<SearchState>) => {
    cancelPending();
    onChange({ ...state, q: searchable, ...patch });
  };
  const phone = useShellViewport() === "phone";
  const [sheetOpen, setSheetOpen] = useState(false);
  const active =
    [state.type, state.kind, state.by, state.fact].filter((value) =>
      value !== undefined
    )
      .length + (state.everywhere && !atTop ? 1 : 0);
  const anySet = state.q !== "" || state.type !== undefined ||
    state.kind !== undefined || state.by !== undefined ||
    state.fact !== undefined;
  // The button says what it clears: the text, the filters, or both.
  const textSet = state.q !== "";
  const filterSet = state.type !== undefined || state.kind !== undefined ||
    state.by !== undefined || state.fact !== undefined;
  const clearLabel = textSet && filterSet
    ? translate("files.search.clearBoth")
    : textSet
    ? translate("files.search.clear")
    : translate("files.filters.clear");
  const clearSearch = anySet
    ? (
      <Button
        variant="outline"
        className="pointer-coarse:h-11"
        onClick={() => {
          setText("");
          change({
            q: "",
            type: undefined,
            kind: undefined,
            by: undefined,
            fact: undefined,
          });
        }}
      >
        {clearLabel}
      </Button>
    )
    : null;
  const filtersSet = state.type !== undefined || state.kind !== undefined ||
    state.by !== undefined || state.fact !== undefined ||
    (state.everywhere && !atTop);
  const filterItems = (
    <>
      {atTop ? null : (
        <FilterSelect
          label={translate("files.search.where")}
          value={state.everywhere ? "all" : "folder"}
          onChange={(value) => change({ everywhere: value === "all" })}
          options={[
            {
              value: "folder",
              label: translate("files.search.where.folder"),
            },
            { value: "all", label: translate("files.search.where.all") },
          ]}
        />
      )}
      <FilterSelect
        label={translate("files.search.type")}
        value={state.type ?? ""}
        onChange={(value) => {
          change({
            type: (MEDIA_GROUPS as readonly string[]).includes(value)
              ? value as MediaGroup
              : undefined,
          });
        }}
        options={[
          { value: "", label: translate("files.search.type.any") },
          ...MEDIA_GROUPS.map((group) => ({
            value: group,
            label: translate(`files.search.type.${group}` as never),
          })),
        ]}
      />
      <FilterSelect
        label={translate("files.search.kind")}
        value={state.kind ?? ""}
        onChange={(value) => {
          change({ kind: value === "" ? undefined : value, fact: undefined });
        }}
        options={kindOptions}
      />
      {state.kind === undefined ? null : (
        <FilterSelect
          label={translate("files.search.fact")}
          help={
            <HelpTip label={translate("files.search.fact.helpLabel")}>
              {translate("files.search.fact.help")}
            </HelpTip>
          }
          value={state.fact ?? ""}
          onChange={(value) => {
            change({ fact: value === "" ? undefined : value });
          }}
          options={factOptions}
        />
      )}
      <FilterSelect
        label={translate("files.search.by")}
        value={state.by ?? ""}
        onChange={(value) => {
          change({ by: value === "" ? undefined : value });
        }}
        options={byOptions}
      />
    </>
  );
  return (
    <div className="flex flex-col gap-2" data-testid="files-search">
      <SearchInput
        label={translate("files.search.label")}
        clearLabel={translate("core.actions.clearSearch")}
        placeholder={translate("files.search.placeholder")}
        message={overLimit
          ? translate("files.search.tooLong", { count: text.trim().length })
          : undefined}
        value={text}
        onText={setText}
        onEscape={() => {
          setText("");
          change({ q: "" });
        }}
      />
      {phone
        ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                className="pointer-coarse:h-11"
                aria-haspopup="dialog"
                onClick={() => setSheetOpen(true)}
              >
                {active > 0
                  ? translate("files.filters.buttonCount", { count: active })
                  : translate("files.filters.button")}
              </Button>
              {trailing}
              {clearSearch}
            </div>
            <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
              <SheetContent
                side="bottom"
                aria-describedby={undefined}
                showCloseButton={false}
              >
                <SheetHeader className="flex-row items-center justify-between">
                  <SheetTitle>{translate("files.filters.title")}</SheetTitle>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="pointer-coarse:size-11"
                    aria-label={translate("files.filters.close")}
                    onClick={() => setSheetOpen(false)}
                  >
                    <XIcon aria-hidden="true" />
                  </Button>
                </SheetHeader>
                <div
                  className="flex flex-col gap-4 px-4 pb-4"
                  data-controls="filters"
                >
                  {filterItems}
                  <Button
                    variant="outline"
                    className="pointer-coarse:h-11"
                    disabled={!filtersSet}
                    onClick={() =>
                      change({
                        type: undefined,
                        kind: undefined,
                        by: undefined,
                        fact: undefined,
                        everywhere: false,
                      })}
                  >
                    {translate("files.filters.clear")}
                  </Button>
                  <Button
                    className="pointer-coarse:h-11"
                    onClick={() => setSheetOpen(false)}
                  >
                    {translate("files.filters.show")}
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
          </>
        )
        : (
          <div
            className="flex flex-wrap items-end gap-2"
            data-controls="filters"
          >
            {filterItems}
            {clearSearch}
          </div>
        )}
    </div>
  );
}

/**
 * Where a Library hit opens: its own page for a workflow or an agent, which is
 * what the folder table opens too. Any other hit has no page of its own and
 * opens the folder it sits in, as does a hit with no id.
 */
export function libraryItemTarget(hit: FileSearchHit):
  | {
    readonly to: "/library/workflows/$workflowId";
    readonly params: { readonly workflowId: string };
  }
  | {
    readonly to: "/library/agents/$agentId";
    readonly params: { readonly agentId: string };
  }
  | null {
  if (hit.source !== "library" || hit.itemId === null) return null;
  if (hit.kind === "workflow") {
    return {
      to: "/library/workflows/$workflowId",
      params: { workflowId: hit.itemId },
    };
  }
  if (hit.kind === "agent") {
    return {
      to: "/library/agents/$agentId",
      params: { agentId: hit.itemId },
    };
  }
  return null;
}

/** The address of that page, for the link's own href. */
export function libraryItemHref(hit: FileSearchHit): string | null {
  const target = libraryItemTarget(hit);
  if (target === null) return null;
  return target.to === "/library/workflows/$workflowId"
    ? `/library/workflows/${target.params.workflowId}`
    : `/library/agents/${target.params.agentId}`;
}

/** The hits of one search as a list; a file opens in its folder, a library item by its path. */
export function FileSearchResults(
  { state, folderPath, onOpen }: {
    readonly state: SearchState;
    /** The folder being browsed ("" at the top). */
    readonly folderPath: string;
    readonly onOpen: (hit: FileSearchHit) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate, locale } = useI18n();
  const phone = useShellViewport() === "phone";
  const search = useInfiniteQuery({
    ...fileSearchQueryOptions(api, scope, {
      ...(state.q.trim() !== "" && !isOverSearchLimit(state.q)
        ? { query: state.q.trim() }
        : {}),
      ...(state.type !== undefined ? { mediaGroup: state.type } : {}),
      ...(state.kind !== undefined ? { kind: state.kind } : {}),
      ...(state.by !== undefined ? { producerId: state.by } : {}),
      ...(splitFact(state.fact) ?? {}),
      ...(!state.everywhere && folderPath !== "" ? { path: folderPath } : {}),
    }),
    enabled: scope.organizationId !== null,
  });
  const hits = search.data?.pages.flatMap((page) => page.items) ?? [];
  if (search.isError) {
    return (
      <Notice
        tone="error"
        action={
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={() => void search.refetch()}
          >
            {translate("files.retry")}
          </Button>
        }
      >
        {translate("files.search.error")}
      </Notice>
    );
  }
  if (search.isPending) {
    return (
      <LoadingArea page>
        <p className="text-sm" aria-busy="true" role="status">
          {translate("files.loading")}
        </p>
      </LoadingArea>
    );
  }
  if (hits.length === 0) {
    const textSet = state.q.trim() !== "";
    const filterSet = state.type !== undefined || state.kind !== undefined ||
      state.by !== undefined || state.fact !== undefined;
    const set = textSet && filterSet ? "both" : filterSet ? "filters" : "text";
    const where = !state.everywhere && folderPath !== "" ? "folder" : "all";
    return (
      <NothingHereState
        scene="empty-search"
        title={translate("files.search.none.title")}
        description={translate(`files.search.none.${set}.${where}` as never)}
      />
    );
  }
  const size = (hit: FileSearchHit) => {
    if (hit.sizeBytes === null) return translate("files.size.none");
    const { value, unit } = sizeParts(hit.sizeBytes);
    return translate(`files.size.${unit}` as never, {
      value: formatNumber(value, locale, {
        maximumFractionDigits: unit === "bytes" ? 0 : 1,
      }),
    });
  };
  const kindName = (hit: FileSearchHit) =>
    hit.source === "files" && hit.kind === "file"
      ? translate("files.kind.none")
      : kindText(hit.kind, translate);
  const where = (hit: FileSearchHit) =>
    hit.source === "library"
      ? translate("files.search.library")
      : searchPlace(hit, translate);
  const link = (hit: FileSearchHit) => (
    <InlineLink
      href={libraryItemHref(hit) ?? hit.path}
      className="font-normal text-foreground no-underline hover:underline"
      data-name="true"
      onClick={(event) => {
        event.preventDefault();
        onOpen(hit);
      }}
    >
      {hit.name}
    </InlineLink>
  );
  const more = search.hasNextPage
    ? (
      <Button
        variant="outline"
        className="self-start pointer-coarse:h-11"
        disabled={search.isFetchingNextPage}
        onClick={() => void search.fetchNextPage()}
      >
        {search.isFetchingNextPage
          ? translate("files.loadingMore")
          : translate("files.loadMore")}
      </Button>
    )
    : null;
  if (phone) {
    return (
      <div className="flex flex-col gap-4" data-testid="files-results">
        <ul
          className="flex flex-col divide-y divide-border"
          aria-label={translate("files.search.results")}
        >
          {hits.map((hit) => (
            <li
              key={`${hit.source}:${hit.path}`}
              data-hit-path={hit.path}
            >
              <article className="flex flex-col gap-1 py-3">
                <span className="text-sm font-medium">{link(hit)}</span>
                <p className="text-xs text-muted-foreground">
                  {translate("files.search.column.where")}: {where(hit)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {translate("files.table.kind")}: {kindName(hit)}
                </p>
                {hit.producerName === null
                  ? null
                  : (
                    <p className="text-xs text-muted-foreground">
                      {translate("files.search.column.madeBy")}:{" "}
                      {hit.producerName}
                    </p>
                  )}
                {hit.sizeBytes === null
                  ? null
                  : (
                    <p className="text-xs text-muted-foreground">
                      {translate("files.table.size")}: {size(hit)}
                    </p>
                  )}
              </article>
            </li>
          ))}
        </ul>
        {more}
      </div>
    );
  }
  const head = "px-3 py-2 text-left text-xs font-medium text-muted-foreground";
  const cell = "px-3 py-2 align-middle";
  return (
    <div className="flex flex-col gap-4" data-testid="files-results">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">
          {translate("files.search.results")}
        </caption>
        <thead>
          <tr className="border-b border-border">
            <th scope="col" className={`${head} w-[30%]`}>
              {translate("files.search.column.name")}
            </th>
            <th scope="col" className={head}>
              {translate("files.search.column.where")}
            </th>
            <th scope="col" className={head}>
              {translate("files.table.kind")}
            </th>
            <th scope="col" className={head}>
              {translate("files.search.column.madeBy")}
            </th>
            <th scope="col" className={`${head} text-right`}>
              {translate("files.table.size")}
            </th>
          </tr>
        </thead>
        <tbody>
          {hits.map((hit) => (
            <tr
              key={`${hit.source}:${hit.path}`}
              data-hit-path={hit.path}
              className="border-b border-border hover:bg-muted/50"
            >
              <td className={cell}>{link(hit)}</td>
              <td className={`${cell} text-muted-foreground`}>{where(hit)}</td>
              <td className={cell}>{kindName(hit)}</td>
              <td className={cell}>
                {hit.producerName ?? translate("files.kind.none")}
              </td>
              <td className={`${cell} text-right tabular-nums`}>{size(hit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {more}
    </div>
  );
}
