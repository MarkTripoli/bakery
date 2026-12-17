import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { Scene } from "@bakery/ui";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailedAction, LoadFailedState } from "@/components/load-failed";
import type { SkillResponse } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  effectiveAccessQueryOptions,
  skillsQueryOptions,
} from "../../api/query.ts";
import { asyncKindForError } from "../../app/async-state.ts";
import { NoAccess, useAccessRefusal } from "../../app/no-access.tsx";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadingArea } from "../../shell/offline-read.tsx";
import { LibraryRows } from "./LibraryRows.tsx";
import {
  belongsToWords,
  changedWhen,
  emptyWords,
  filterWords,
  serverScope,
  SKILL_FILTERS,
  SKILL_SEARCH_MAX,
  skillBadges,
  type SkillFilter,
  skillFilter,
  skillSearch,
  versionInUseWords,
  type Words,
} from "./skills-state.ts";

/** How long typing rests before the search is sent. */
const SEARCH_REST_MS = 300;

function SkillSearch(
  { clearLabel, label, phone, value, onText }: {
    readonly clearLabel: string;
    readonly label: string;
    readonly phone: boolean;
    readonly value: string;
    readonly onText: (text: string) => void;
  },
) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={phone ? "relative w-full" : "relative w-72"}
      data-slot="search-field"
    >
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={input}
        type="search"
        aria-label={label}
        className="pr-9 pl-8 pointer-coarse:h-11"
        maxLength={SKILL_SEARCH_MAX}
        placeholder={label}
        value={value}
        onChange={(event) => onText(event.currentTarget.value)}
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
  );
}

export function SkillsTab(
  { onNewSkill, offline }: {
    readonly onNewSkill: () => void;
    readonly offline: boolean;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate, locale, timeZone } = useI18n();
  const phone = useShellViewport() === "phone";
  const search = useSearch({ strict: false }) as {
    scope?: string;
    q?: string;
  };
  const filter = skillFilter(search.scope);
  const q = skillSearch(search.q);
  const [text, setText] = useState(search.q ?? "");
  const skills = useInfiniteQuery(
    skillsQueryOptions(api, scope, { scope: serverScope(filter), q }),
  );
  const access = useQuery(effectiveAccessQueryOptions(api, scope));
  const refuses = useAccessRefusal();
  const mayStart = filter === "personal" ||
    filter === "organization" && access.data?.role === "admin";

  const go = (next: { filter?: SkillFilter; q?: string | undefined }) => {
    const nextFilter = next.filter ?? filter;
    const nextQ = "q" in next ? next.q : q;
    void navigate({
      to: "/library",
      search: {
        tab: "skills",
        ...(nextFilter === "all" ? {} : { scope: nextFilter }),
        ...(nextQ === undefined ? {} : { q: nextQ }),
      },
      replace: true,
    });
  };

  // The URL follows the field once typing rests.
  useEffect(() => {
    const wanted = skillSearch(text);
    if (wanted === q) return;
    const timer = setTimeout(() => go({ q: wanted }), SEARCH_REST_MS);
    return () => clearTimeout(timer);
  });

  const words = (entry: Words) => translate(entry.key, entry.values);
  const now = new Date();
  const rows: SkillResponse[] =
    skills.data?.pages.flatMap((page) => page.items) ?? [];
  const versionText = (skill: SkillResponse) =>
    words(versionInUseWords(skill).words);
  const changed = (skill: SkillResponse) =>
    changedWhen(skill.updatedAt, now, locale, timeZone);

  const filterLabel = translate("library.skills.filter.label");
  const filterControl = phone
    ? (
      <Combobox
        appearance="filter"
        label={filterLabel}
        name="skills-filter"
        onChange={(event) => go({ filter: skillFilter(event.target.value) })}
        options={SKILL_FILTERS.map((value) => ({
          label: translate("library.skills.filter.show", {
            choice: words(filterWords(value)),
          }),
          value,
        }))}
        value={filter}
      />
    )
    : (
      <ToggleGroup
        aria-label={filterLabel}
        className="flex-wrap"
        data-name="skills-filter"
        role="group"
        type="single"
        variant="outline"
        value={filter}
        onValueChange={(value) => {
          if (value === "") return;
          go({ filter: skillFilter(value) });
        }}
      >
        {SKILL_FILTERS.map((value) => (
          <ToggleGroupItem
            className="pointer-coarse:h-11"
            key={value}
            value={value}
          >
            {words(filterWords(value))}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    );
  const searchField = (
    <SkillSearch
      clearLabel={translate("core.actions.clearSearch")}
      label={translate("library.skills.search")}
      phone={phone}
      value={text}
      onText={setText}
    />
  );
  const toolbar = phone
    ? (
      <div className="flex flex-col gap-4">
        {filterControl}
        {searchField}
      </div>
    )
    : (
      <div className="flex flex-wrap items-center justify-between gap-4">
        {filterControl}
        {searchField}
      </div>
    );

  if (skills.isError && refuses(skills.error)) {
    return <NoAccess page={translate("library.title")} />;
  }

  let body;
  if (skills.isError) {
    const offline = asyncKindForError(skills.error) === "offline";
    body = (
      <LoadFailedState
        scene={offline ? "offline" : "server-error"}
        title={translate(
          offline ? "library.offlineTitle" : "library.skills.error",
        )}
        description={translate(
          offline ? "library.offlineDescription" : "library.error.description",
        )}
        action={
          <LoadFailedAction
            onClick={() => void skills.refetch()}
          >
            {translate("library.retry")}
          </LoadFailedAction>
        }
      />
    );
  } else if (skills.isPending) {
    body = (
      <LoadingArea page>
        <div className="flex flex-col gap-4" aria-busy="true">
          <p className="text-sm text-foreground/70" role="status">
            {translate("library.skills.loading")}
          </p>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </LoadingArea>
    );
  } else if (rows.length === 0) {
    const empty = emptyWords(filter, q);
    const readOnly = q === undefined && filter === "organization" &&
      access.data !== undefined && !mayStart;
    const description = readOnly
      ? translate("library.skills.empty.organization.readOnly")
      : empty.description === null
      ? undefined
      : words(empty.description);
    body = (
      <Empty
        className="gap-4 p-8 font-sans text-foreground md:p-8"
        data-state="empty"
        data-variant={q === undefined ? "firstUse" : "filtered"}
      >
        <EmptyHeader>
          {q === undefined ? null : (
            <EmptyMedia>
              <Scene scene="empty-search" />
            </EmptyMedia>
          )}
          <h2 className="text-lg font-medium tracking-tight text-foreground">
            {words(empty.title)}
          </h2>
          {description === undefined
            ? null
            : <EmptyDescription>{description}</EmptyDescription>}
        </EmptyHeader>
        {q !== undefined
          ? (
            <EmptyContent>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setText("");
                  go({ q: undefined });
                }}
              >
                {translate("library.skills.clearSearch")}
              </Button>
            </EmptyContent>
          )
          : mayStart
          ? (
            <EmptyContent>
              <Button
                type="button"
                variant="default"
                disabled={offline}
                onClick={onNewSkill}
              >
                {translate("library.skills.new")}
              </Button>
            </EmptyContent>
          )
          : null}
      </Empty>
    );
  } else {
    body = (
      <LibraryRows
        idAttribute="data-skill"
        label={translate("library.skills.listLabel")}
        onNavigate={(row) => void navigate({ to: row.href })}
        phone={phone}
        rows={rows.map((skill) => ({
          id: skill.id,
          name: skill.name,
          line: translate("library.skills.rowLine", {
            belongsTo: words(belongsToWords(skill.scope)),
            version: versionText(skill),
            changed: changed(skill),
          }),
          ...(skillBadges(skill).length === 0 ? {} : {
            badge: translate("library.skills.badge.turnedOff"),
            tone: "warning" as const,
          }),
          note: "",
          href: `/library/skills/${skill.id}`,
          openLabel: translate("library.skills.openLabel", {
            name: skill.name,
          }),
        }))}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="library-skills">
      {toolbar}
      {body}
      {skills.hasNextPage && !skills.isError
        ? (
          <Button
            aria-busy={skills.isFetchingNextPage || undefined}
            disabled={skills.isFetchingNextPage}
            onClick={() => void skills.fetchNextPage()}
            type="button"
            variant="outline"
          >
            {skills.isFetchingNextPage
              ? <Loader2Icon aria-hidden="true" className="animate-spin" />
              : null}
            {translate("library.skills.loadMore")}
          </Button>
        )
        : null}
    </div>
  );
}
