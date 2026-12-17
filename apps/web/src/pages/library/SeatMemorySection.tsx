import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { DataTable, ExpandableText } from "@/components/ui/data-table";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { SkillPanel } from "@/components/skills/skill-layout";
import { ArtifactNotice } from "../ArtifactPublish.tsx";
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
    return <p className="text-sm text-foreground/70">{say("notAvailable")}</p>;
  }
  return (
    <p className="text-sm text-foreground/70">
      <RouterLink
        to="/tasks/$taskId/artifacts/$artifactId"
        params={{ taskId, artifactId: entry.sourceArtifactId }}
        search={{ version: entry.sourceArtifactVersionId }}
        variant="sentence"
      >
        {say("source", { name: artifactName, version: versionNumber })}
      </RouterLink>
    </p>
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
    <p className="text-sm text-foreground/70">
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
    </p>
  );
}

function EntryText({ entry }: { readonly entry: SeatMemoryEntry }) {
  const say = useSay();
  if (entry.body === null) {
    return (
      <p className="text-sm text-foreground/70">
        {say(`hidden.${entry.source.state}`)}
      </p>
    );
  }
  return (
    <ExpandableText
      hideLabel={say("showLess")}
      showControlLabel={say("showAllOf", {
        name: entry.source.artifactName ?? "",
        version: entry.source.versionNumber ?? 0,
      })}
      showLabel={say("showAll")}
      variant="body"
    >
      {entry.body}
    </ExpandableText>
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
      <div className="flex flex-col gap-2" role="list">
        {rows.map((entry) => (
          <div
            className="flex flex-col gap-2"
            data-memory-entry={entry.id}
            key={entry.id}
            role="listitem"
          >
            <EntryText entry={entry} />
            <div className="flex flex-wrap items-center gap-2">
              <SourceFile entry={entry} />
              <SourceRun entry={entry} seats={seats} />
              <p className="text-sm text-foreground/70">
                <Recorded at={entry.createdAt} />
              </p>
            </div>
            {retiring === null
              ? null
              : <RetireEntry {...retiring} entry={entry} />}
            <Separator />
          </div>
        ))}
      </div>
    );
  }
  return (
    <DataTable<SeatMemoryEntry>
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
            <div className="flex flex-col gap-1">
              <SourceFile entry={entry} />
              <SourceRun entry={entry} seats={seats} />
            </div>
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
            <Button
              type="button"
              variant="outline"
              onClick={() => void list.refetch()}
            >
              {say("retry")}
            </Button>
          }
          error={list.error}
          page={false}
          title={say("loadFailed")}
        />
      );
    }
    return (
      <LoadingArea>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-full" />
        </div>
      </LoadingArea>
    );
  }
  const first = list.data.pages[0]!;
  const rows = list.data.pages.flatMap((page) => page.items);
  const retiredLine = retiredNow === 0 ? null : (
    <div
      className="flex flex-col"
      id={RETIRED_LINE}
      role="status"
      tabIndex={-1}
    >
      <p className="text-sm">{say("retired")}</p>
    </div>
  );
  if (rows.length === 0 && !list.hasNextPage) {
    return (
      <div className="flex flex-col gap-2">
        {retiredLine}
        <p className="text-sm">
          {say(first.totalRetired > 0 ? "allRetired" : "empty")}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-foreground/70" data-memory-count>
        {say("count", { total: first.totalCurrent, max: first.maxCurrent })}
      </p>
      {first.totalCurrent >= first.maxCurrent
        ? <p className="text-sm text-foreground/70">{say("full")}</p>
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
          <ArtifactNotice tone="error">
            {say("moreFailed")}
          </ArtifactNotice>
        )
        : null}
      {list.hasNextPage
        ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              aria-busy={list.isFetchingNextPage || undefined}
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
              type="button"
              variant="outline"
            >
              {list.isFetchingNextPage
                ? <Loader2Icon aria-hidden="true" className="animate-spin" />
                : null}
              {say("showMore")}
            </Button>
          </div>
        )
        : null}
    </div>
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
    <SkillPanel data-testid="workflow-seat-memory" title={say("title")}>
      {picked === undefined
        ? (
          <LoadingArea>
            <Skeleton className="h-4 w-full" />
          </LoadingArea>
        )
        : (
          <div className="flex flex-col gap-2">
            <Combobox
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
          </div>
        )}
    </SkillPanel>
  );
}
