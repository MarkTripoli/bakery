import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useEffect, useRef } from "react";
import type { SeatMemoryEntry } from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  seatMemoryCountQueryOptions,
  seatMemoryQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useShellViewport } from "../../app/responsive.ts";
import { RouterLink } from "../../app/router-link.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { LoadFailed, LoadingArea } from "../../shell/offline-read.tsx";
import { relativeTime } from "../session-thread-model.ts";
import type { MemorySeat } from "./memory-seats.ts";

const SECTION = '[data-testid="workflow-seat-memory"]';

type Say = (key: string, values?: Record<string, string | number>) => string;

function useSay(): Say {
  const { translate } = useI18n();
  return (key, values) =>
    translate(`library.seatMemory.${key}` as never, values as never);
}

function Recorded({ at }: { readonly at: string }) {
  const { locale, timeZone } = useI18n();
  const exact = new Intl.DateTimeFormat(locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone,
  }).format(new Date(at));
  return (
    <time dateTime={at} title={exact}>
      {relativeTime(at, locale, new Date()).label}
    </time>
  );
}

function SourceFile({ entry }: { readonly entry: SeatMemoryEntry }) {
  const say = useSay();
  const { taskId, artifactName, versionNumber } = entry.source;
  if (
    taskId === null || artifactName === null || versionNumber === null ||
    entry.sourceArtifactId === null || entry.sourceArtifactVersionId === null
  ) return null;
  return (
    <RouterLink
      to="/tasks/$taskId/artifacts/$artifactId"
      params={{ taskId, artifactId: entry.sourceArtifactId }}
      search={{ version: entry.sourceArtifactVersionId }}
    >
      {say("source", { name: artifactName, version: versionNumber })}
    </RouterLink>
  );
}

function SourceRun({ entry }: { readonly entry: SeatMemoryEntry }) {
  const say = useSay();
  if (entry.run === null || entry.source.taskId === null) return null;
  return (
    <UI.Text variant="muted">
      <RouterLink
        to="/tasks/$taskId"
        params={{ taskId: entry.source.taskId }}
        search={entry.run.stepId === null
          ? {}
          : { at: `step:${entry.run.stepId}` }}
      >
        {say("run", { run: entry.run.number, step: entry.run.stepName })}
      </RouterLink>
    </UI.Text>
  );
}

function EntryText({ entry }: { readonly entry: SeatMemoryEntry }) {
  const say = useSay();
  if (entry.body === null) return null;
  return (
    <UI.ExpandableText
      hideLabel={say("showLess")}
      showControlLabel={say("showAllOf", {
        name: entry.source.artifactName ?? "",
        version: entry.source.versionNumber ?? 0,
      })}
      showLabel={say("showAll")}
      variant="body"
    >
      {entry.body}
    </UI.ExpandableText>
  );
}

function Entries({ rows }: { readonly rows: readonly SeatMemoryEntry[] }) {
  const say = useSay();
  const phone = useShellViewport() === "phone";
  if (phone) {
    return (
      <UI.Stack gap="standard" role="list">
        {rows.map((entry) => (
          <UI.Stack
            data-memory-entry={entry.id}
            gap="tight"
            key={entry.id}
            role="listitem"
          >
            <EntryText entry={entry} />
            <UI.Inline gap="compact">
              <UI.Text variant="muted">
                <SourceFile entry={entry} />
              </UI.Text>
              <SourceRun entry={entry} />
              <UI.Text variant="muted">
                <Recorded at={entry.createdAt} />
              </UI.Text>
            </UI.Inline>
          </UI.Stack>
        ))}
      </UI.Stack>
    );
  }
  return (
    <UI.DataTable<SeatMemoryEntry>
      caption={say("title")}
      captionHidden
      columns={[
        {
          id: "remembers",
          header: say("remembers"),
          rowHeader: true,
          cell: (entry) => <EntryText entry={entry} />,
        },
        {
          id: "from",
          header: say("from"),
          width: "16rem",
          cell: (entry) => (
            <UI.Stack gap="none">
              <SourceFile entry={entry} />
              <SourceRun entry={entry} />
            </UI.Stack>
          ),
        },
        {
          id: "recorded",
          header: say("recorded"),
          nowrap: true,
          cell: (entry) => <Recorded at={entry.createdAt} />,
        },
      ]}
      getRowAttributes={(entry) => ({ "data-memory-entry": entry.id })}
      getRowKey={(entry) => entry.id}
      rowSize="auto"
      rows={[...rows]}
    />
  );
}

function SeatEntries(
  { workflowId, seat, onLoaded }: {
    readonly workflowId: string;
    readonly seat: string;
    readonly onLoaded: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const say = useSay();
  const list = useInfiniteQuery(
    seatMemoryQueryOptions(api, scope, workflowId, seat),
  );
  const loaded = list.data !== undefined;
  useEffect(() => {
    if (loaded) onLoaded();
  }, [loaded, onLoaded]);
  if (list.data === undefined) {
    if (list.isError) {
      return (
        <LoadFailed
          action={
            <UI.Button
              variant="secondary"
              onClick={() => void list.refetch()}
            >
              {say("retry")}
            </UI.Button>
          }
          error={list.error}
          page={false}
          title={say("loadFailed")}
        />
      );
    }
    return (
      <LoadingArea>
        <UI.Stack gap="compact">
          <UI.Skeleton shape="text" />
          <UI.Skeleton shape="text" />
        </UI.Stack>
      </LoadingArea>
    );
  }
  const first = list.data.pages[0]!;
  const rows = list.data.pages.flatMap((page) => page.items);
  if (rows.length === 0) return <UI.Text>{say("empty")}</UI.Text>;
  return (
    <UI.Stack gap="compact">
      <UI.Text data-memory-count variant="muted">
        {say("count", { total: first.totalCurrent, max: first.maxCurrent })}
      </UI.Text>
      {first.totalCurrent >= first.maxCurrent
        ? <UI.Text variant="muted">{say("full")}</UI.Text>
        : null}
      <Entries rows={rows} />
      {list.isFetchNextPageError
        ? (
          <UI.InlineNotice role="alert" tone="error">
            {say("moreFailed")}
          </UI.InlineNotice>
        )
        : null}
      {list.hasNextPage
        ? (
          <UI.Inline>
            <UI.Button
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
              type="button"
              variant="outline"
            >
              {say("showMore")}
            </UI.Button>
          </UI.Inline>
        )
        : null}
    </UI.Stack>
  );
}

function seatLabels(seats: readonly MemorySeat[]) {
  return seats.map((seat) =>
    seats.filter((other) => other.name === seat.name).length === 1
      ? seat.name
      : `${seat.name}, ${seat.route}`
  );
}

export function SeatMemorySection(
  { workflowId, seats, asked, onPick }: {
    readonly workflowId: string;
    readonly seats: readonly MemorySeat[];
    readonly asked: string | null;
    readonly onPick: (seat: string) => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const say = useSay();
  const counts = useQueries({
    queries: seats.map((seat) =>
      seatMemoryCountQueryOptions(api, scope, workflowId, seat.key)
    ),
  });
  const settled = counts.every((count) => !count.isPending);
  const picked = seats.find((seat) => seat.key === asked) ??
    (settled
      ? seats.find((_, index) =>
        (counts[index]?.data?.totalCurrent ?? 0) > 0
      ) ?? seats[0]
      : undefined);
  const toScroll = useRef(asked !== null);
  const scrollOnce = useRef(() => {
    if (!toScroll.current) return;
    toScroll.current = false;
    document.querySelector(SECTION)?.scrollIntoView({ block: "start" });
  }).current;
  const labels = seatLabels(seats);
  return (
    <UI.ListSection
      data-testid="workflow-seat-memory"
      flush
      title={say("title")}
      variant="list"
    >
      {picked === undefined
        ? (
          <LoadingArea>
            <UI.Skeleton shape="text" />
          </LoadingArea>
        )
        : (
          <UI.Stack gap="compact">
            <UI.Combobox
              label={say("seat")}
              onChange={(event) => onPick(event.target.value)}
              options={seats.map((seat, index) => {
                const total = counts[index]?.data?.totalCurrent;
                return {
                  value: seat.key,
                  label: total === undefined
                    ? labels[index]!
                    : say("seatOption", {
                      seat: labels[index]!,
                      count: total,
                    }),
                };
              })}
              value={picked.key}
              width="short"
            />
            <SeatEntries
              key={picked.key}
              onLoaded={scrollOnce}
              seat={picked.key}
              workflowId={workflowId}
            />
          </UI.Stack>
        )}
    </UI.ListSection>
  );
}
