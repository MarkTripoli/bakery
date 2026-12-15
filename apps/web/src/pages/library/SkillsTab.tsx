import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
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
      <UI.Combobox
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
      <UI.SegmentedControl
        aria-label={filterLabel}
        name="skills-filter"
        onChange={(value) => go({ filter: skillFilter(value) })}
        options={SKILL_FILTERS.map((value) => ({
          label: words(filterWords(value)),
          value,
        }))}
        value={filter}
        variant="inline"
      />
    );
  const searchField = (
    <UI.SearchField
      clearLabel={translate("core.actions.clearSearch")}
      aria-label={translate("library.skills.search")}
      maxLength={SKILL_SEARCH_MAX}
      onChange={(event) => setText(event.currentTarget.value)}
      placeholder={translate("library.skills.search")}
      size={28}
      value={text}
    />
  );
  // One row on a wide screen, as the design draws it: the filter at its own
  // width, the search about 280px at the end. Stacked on a phone.
  const toolbar = phone
    ? (
      <UI.Stack gap="standard">
        {filterControl}
        {searchField}
      </UI.Stack>
    )
    : (
      <UI.Inline gap="standard" variant="between">
        {filterControl}
        {searchField}
      </UI.Inline>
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
        <UI.Stack gap="standard" aria-busy="true">
          <UI.Text variant="muted" role="status">
            {translate("library.skills.loading")}
          </UI.Text>
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
          <UI.Skeleton shape="row" />
        </UI.Stack>
      </LoadingArea>
    );
  } else if (rows.length === 0) {
    const empty = emptyWords(filter, q);
    const readOnly = q === undefined && filter === "organization" &&
      access.data !== undefined && !mayStart;
    body = (
      <UI.EmptyState
        scene={q === undefined ? undefined : "empty-search"}
        title={words(empty.title)}
        description={readOnly
          ? translate("library.skills.empty.organization.readOnly")
          : empty.description === null
          ? undefined
          : words(empty.description)}
        action={q !== undefined
          ? (
            <UI.Button
              variant="secondary"
              onClick={() => {
                setText("");
                go({ q: undefined });
              }}
            >
              {translate("library.skills.clearSearch")}
            </UI.Button>
          )
          : mayStart
          ? (
            <UI.Button
              variant="primary"
              disabled={offline}
              onClick={onNewSkill}
            >
              {translate("library.skills.new")}
            </UI.Button>
          )
          : undefined}
        variant={q === undefined ? "firstUse" : "filtered"}
      />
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
    <UI.Stack gap="spacious" data-testid="library-skills">
      {toolbar}
      {body}
      {skills.hasNextPage && !skills.isError
        ? (
          <UI.Button
            loading={skills.isFetchingNextPage}
            onClick={() => void skills.fetchNextPage()}
            type="button"
            variant="secondary"
          >
            {translate("library.skills.loadMore")}
          </UI.Button>
        )
        : null}
    </UI.Stack>
  );
}
