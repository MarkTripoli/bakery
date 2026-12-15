import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useEffect, useRef, useState } from "react";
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
import { seatStepName } from "./memory-seats.ts";
import type { MemorySeat } from "./memory-seats.ts";
import { RetireEntry } from "./RetireEntry.tsx";

const SECTION = '[data-testid="workflow-seat-memory"]';
const RETIRED_LINE = "seat-memory-retired";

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
  const { state, taskId, artifactName, versionNumber } = entry.source;
  if (
    state !== "available" || taskId === null || artifactName === null ||
    versionNumber === null || entry.sourceArtifactId === null ||
    entry.sourceArtifactVersionId === null
  ) {
    return <UI.Text variant="muted">{say("notAvailable")}</UI.Text>;
  }
  return (
    <UI.Text variant="muted">
      <RouterLink
        to="/tasks/$taskId/artifacts/$artifactId"
        params={{ taskId, artifactId: entry.sourceArtifactId }}
        search={{ version: entry.sourceArtifactVersionId }}
        variant="sentence"
      >
        {say("source", { name: artifactName, version: versionNumber })}
      </RouterLink>
    </UI.Text>
  );
}

function SourceRun(
  { entry, seats }: {
    readonly entry: SeatMemoryEntry;
    readonly seats: readonly MemorySeat[];
  },
) {
  const say = useSay();
  const { translate } = useI18n();
  const { taskId } = entry.source;
  if (entry.run === null || taskId === null) return null;
  return (
    <UI.Text variant="muted">
      <RouterLink
        to="/tasks/$taskId"
        params={{ taskId }}
        search={entry.run.stepId === null
          ? {}
          : { at: `step:${entry.run.stepId}` }}
        variant="sentence"
      >
        {say("run", {
          run: entry.run.number,
          step: seatStepName(translate, seats, entry.run.stepName),
        })}
      </RouterLink>
    </UI.Text>
  );
}

function EntryText({ entry }: { readonly entry: SeatMemoryEntry }) {
  const say = useSay();
  if (entry.body === null) {
    return (
      <UI.Text variant="muted">
        {say(`hidden.${entry.source.state}`)}
      </UI.Text>
    );
  }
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

type Retiring = Readonly<{
  workflowId: string;
  seat: string;
  onRetired: () => void;
}>;

function Entries(
  { rows, seats, retiring }: {
    readonly rows: readonly SeatMemoryEntry[];
    readonly seats: readonly MemorySeat[];
    readonly retiring: Retiring | null;
  },
) {
  const say = useSay();
  const phone = useShellViewport() === "phone";
  if (phone) {
    return (
      <UI.Stack gap="compact" role="list">
        {rows.map((entry) => (
          <UI.Stack
            data-memory-entry={entry.id}
            gap="compact"
            key={entry.id}
            role="listitem"
          >
            <EntryText entry={entry} />
            <UI.Inline gap="compact">
              <SourceFile entry={entry} />
              <SourceRun entry={entry} seats={seats} />
              <UI.Text variant="muted">
                <Recorded at={entry.createdAt} />
              </UI.Text>
            </UI.Inline>
            {retiring === null
              ? null
              : <RetireEntry {...retiring} entry={entry} />}
            <UI.Divider />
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
            <UI.Stack gap="tight">
              <SourceFile entry={entry} />
              <SourceRun entry={entry} seats={seats} />
            </UI.Stack>
          ),
        },
        {
          id: "recorded",
          header: say("recorded"),
          nowrap: true,
          cell: (entry) => <Recorded at={entry.createdAt} />,
        },
        ...(retiring === null ? [] : [{
          id: "action",
          header: say("action"),
          width: "16rem",
          cell: (entry: SeatMemoryEntry) => (
            <RetireEntry {...retiring} entry={entry} />
          ),
        }]),
      ]}
      getRowAttributes={(entry) => ({ "data-memory-entry": entry.id })}
      getRowKey={(entry) => entry.id}
      rowSize="auto"
      rows={[...rows]}
      textRows
    />
  );
}

function SeatEntries(
  { workflowId, seat, seats, canRetire, onLoaded, onRetired }: {
    readonly workflowId: string;
    readonly seat: string;
    readonly seats: readonly MemorySeat[];
    readonly canRetire: boolean;
    readonly onLoaded: () => void;
    readonly onRetired: () => void;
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
  const [retiredNow, setRetiredNow] = useState(0);
  useEffect(() => {
    if (retiredNow > 0) document.getElementById(RETIRED_LINE)?.focus();
  }, [retiredNow]);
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
  const retiredLine = retiredNow === 0
    ? null
    : (
      <UI.Stack id={RETIRED_LINE} role="status" tabIndex={-1}>
        <UI.Text>{say("retired")}</UI.Text>
      </UI.Stack>
    );
  if (rows.length === 0 && !list.hasNextPage) {
    return (
      <UI.Stack gap="compact">
        {retiredLine}
        <UI.Text>
          {say(first.totalRetired > 0 ? "allRetired" : "empty")}
        </UI.Text>
      </UI.Stack>
    );
  }
  return (
    <UI.Stack gap="compact">
      <UI.Text data-memory-count variant="muted">
        {say("count", { total: first.totalCurrent, max: first.maxCurrent })}
      </UI.Text>
      {first.totalCurrent >= first.maxCurrent
        ? <UI.Text variant="muted">{say("full")}</UI.Text>
        : null}
      {retiredLine}
      <Entries
        retiring={canRetire
          ? {
            workflowId,
            seat,
            onRetired: () => {
              onRetired();
              setRetiredNow((count) => count + 1);
            },
          }
          : null}
        rows={rows}
        seats={seats}
      />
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
              variant="secondary"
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
  { workflowId, seats, asked, canRetire, onPick }: {
    readonly workflowId: string;
    readonly canRetire: boolean;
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
  const [retiredFrom, setRetiredFrom] = useState<string | null>(null);
  const picked = seats.find((seat) => seat.key === (asked ?? retiredFrom)) ??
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
    <UI.Panel data-testid="workflow-seat-memory">
      <UI.PanelHead title={say("title")} />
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
              canRetire={canRetire}
              key={picked.key}
              onLoaded={scrollOnce}
              onRetired={() => setRetiredFrom(picked.key)}
              seat={picked.key}
              seats={seats}
              workflowId={workflowId}
            />
          </UI.Stack>
        )}
    </UI.Panel>
  );
}
