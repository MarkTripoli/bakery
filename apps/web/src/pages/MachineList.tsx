import type { Translator } from "@bakery/i18n";
import { ChevronRightIcon, ServerIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { WorkerResponse } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  type CodingAgent,
  codingAgents,
  machineBadge,
  machineLastSeen,
  type MachineReason,
  machineReason,
  machineRowAction,
} from "./machine-state.ts";
import { LoadingArea } from "../shell/offline-read.tsx";
import { workerVersionLine } from "./machine-worker-version.ts";

type MachineRow = WorkerResponse;

export type FoundAgents = ReadonlyMap<string, readonly CodingAgent[]>;

export function noAgentsFound(
  row: MachineRow,
  found: readonly CodingAgent[] | undefined,
): boolean {
  return found !== undefined && found.length === 0 &&
    machineReason(row) === null && machineBadge(row) !== "retired";
}

export function shownAgents(
  row: MachineRow,
  found: readonly CodingAgent[] | undefined,
): readonly CodingAgent[] {
  return found ?? codingAgents(row.capabilities);
}

function slotText(row: MachineRow, translate: Translator): string {
  return row.activeAttemptCount === 0
    ? translate("machines.row.free" as never)
    : translate("machines.row.running" as never, {
      running: row.activeAttemptCount,
      slots: row.slots,
    });
}

export function machineLine(
  row: MachineRow,
  translate: Translator,
  found?: readonly CodingAgent[],
): string {
  const reason = machineReason(row);
  if (reason !== null) return reasonText(reason, translate);
  const agents = shownAgents(row, found).map((agent) =>
    translate(`machines.agent.${agent}` as never)
  );
  return [
    translate(`machines.os.${row.os}` as never),
    ...(agents.length > 0 ? [agents.join(", ")] : []),
    ...(noAgentsFound(row, found) ? [] : [slotText(row, translate)]),
  ].join(" · ");
}

export function tasksAtRisk(row: MachineRow): number {
  const badge = machineBadge(row);
  return badge === "offline" || badge === "notResponding"
    ? row.unsettledAttemptCount ?? 0
    : 0;
}

function atRiskLine(
  row: MachineRow,
  translate: Translator,
): string | undefined {
  const count = tasksAtRisk(row);
  return count === 0
    ? undefined
    : translate("machines.row.mayBeLost" as never, { count });
}

function reasonText(reason: MachineReason, translate: Translator): string {
  if (reason.kind !== "checkFailed") {
    return translate(`machines.reason.${reason.kind}` as never);
  }
  if (reason.unchecked === undefined) {
    return translate("machines.reason.checkFailed" as never, {
      count: reason.count,
    });
  }
  return reason.count === 0
    ? translate("machines.reason.checkUnchecked" as never, {
      count: reason.unchecked,
    })
    : translate("machines.reason.checkMixed" as never, {
      failed: reason.count,
      unchecked: reason.unchecked,
    });
}

const SUMMARY_TONE = {
  ok: "text-emerald-700 dark:text-emerald-400",
  warn: "text-amber-700 dark:text-amber-400",
  off: "text-muted-foreground",
} as const;

const TONE = {
  ready: "ok",
  needsAttention: "warn",
  offline: "warn",
  notResponding: "warn",
} as const;

function lastSeenLine(
  row: MachineRow,
  translate: Translator,
  locale: string,
  timeZone: string,
) {
  const badge = machineBadge(row);
  if (badge !== "offline" && badge !== "notResponding") return null;
  if (!row.lastHeartbeatAt) return null;
  const seen = machineLastSeen(
    row.lastHeartbeatAt,
    locale,
    timeZone,
    Date.now(),
  );
  return (
    <span title={seen.exact}>
      {translate("machines.row.lastSeen" as never, { time: seen.label })}
    </span>
  );
}

function describe(
  row: MachineRow,
  translate: Translator,
  locale: string,
  timeZone: string,
  found: readonly CodingAgent[] | undefined,
) {
  const text = [
    machineLine(row, translate, found),
    atRiskLine(row, translate),
    workerVersionLine(row, translate),
  ].filter(Boolean).join(" · ");
  const seen = lastSeenLine(row, translate, locale, timeZone);
  return seen ? <>{text} · {seen}</> : text;
}

export function MachineList(
  { rows, loading, stale, found, onOpen, translate }: {
    rows: readonly MachineRow[];
    loading: boolean;
    stale: boolean;
    found: FoundAgents;
    onOpen: (row: MachineRow, tab?: "checks") => void;
    translate: Translator;
  },
) {
  const { locale, timeZone } = useI18n();
  if (loading && rows.length === 0) {
    return (
      <LoadingArea
        page
        offlineMessage={translate("shell.states.areaOfflineMachines" as never)}
      >
        <p className="text-sm text-foreground/70" role="status">
          {translate("machines.loading" as never)}
        </p>
        <div
          className="flex flex-col gap-4"
          role="list"
          aria-label={translate("machines.table" as never)}
          aria-busy="true"
          data-list-state="loading"
        >
          {[0, 1, 2].map((index) => (
            <div key={index} role="listitem">
              <Skeleton className="h-12 w-full motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      </LoadingArea>
    );
  }
  return (
    <Card className="gap-0 py-0" data-list-state={stale ? "stale" : "ready"}>
      <div
        className="px-4"
        role="list"
        aria-label={translate("machines.table" as never)}
      >
        {rows.map((row) => {
          const badge = machineBadge(row);
          const agents = found.get(row.id);
          const missing = noAgentsFound(row, agents);
          const tone = missing
            ? "warn"
            : badge in TONE
            ? TONE[badge as keyof typeof TONE]
            : "off";
          return (
            <div key={row.id} role="listitem">
              <a
                className="-mx-4 flex min-h-14 items-center gap-3 border-b border-border px-4 py-3 text-sm outline-none last:border-b-0 hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50"
                data-agents-found={missing ? "none" : undefined}
                data-machine-id={row.id}
                data-slot="machine-row"
                href={missing
                  ? `/machines/${row.id}/checks`
                  : `/machines/${row.id}`}
                onClick={(event) => {
                  if (
                    event.defaultPrevented || event.metaKey || event.ctrlKey ||
                    event.shiftKey || event.button !== 0
                  ) return;
                  event.preventDefault();
                  onOpen(row, missing ? "checks" : undefined);
                }}
              >
                <span
                  aria-hidden="true"
                  className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                >
                  <ServerIcon className="size-5" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className="truncate font-medium"
                    data-slot="machine-row-title"
                  >
                    {row.name}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {describe(row, translate, locale, timeZone, agents)}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 text-xs font-medium",
                    SUMMARY_TONE[tone],
                  )}
                  data-slot="machine-row-summary"
                  data-tone={tone}
                >
                  {translate(
                    (missing
                      ? "machines.badge.noAgents"
                      : `machines.badge.${badge}`) as never,
                  )}
                </span>
                {missing || machineRowAction(row) === "fix"
                  ? (
                    <span
                      className="shrink-0 text-xs font-medium text-primary"
                      data-slot="machine-row-action"
                    >
                      {missing
                        ? translate("machines.row.checksAndSoftware" as never)
                        : translate("machines.row.fix" as never)}
                    </span>
                  )
                  : null}
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </a>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
