import type { Translator } from "@bakery/i18n";
import * as UI from "@bakery/ui";
import type { WorkerResponse } from "../api/client.ts";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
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

/**
 * The line under a machine's name: the reason it cannot take work, in a
 * sentence, or else what it is: its system, the coding agents it runs and how
 * many tasks it takes at once.
 */
export function machineLine(
  row: MachineRow,
  translate: Translator,
): string {
  const reason = machineReason(row);
  if (reason !== null) return reasonText(reason, translate);
  const agents = codingAgents(row.capabilities).map((agent) =>
    translate(`machines.agent.${agent}` as never)
  );
  return [
    translate(`machines.os.${row.os}` as never),
    ...(agents.length > 0 ? [agents.join(", ")] : []),
    row.activeAttemptCount === 0
      ? translate("machines.row.free" as never)
      : translate("machines.row.running" as never, {
        running: row.activeAttemptCount,
        slots: row.slots,
      }),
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
) {
  const text = [
    machineLine(row, translate),
    atRiskLine(row, translate),
    workerVersionLine(row, translate),
  ].filter(Boolean).join(" · ");
  const seen = lastSeenLine(row, translate, locale, timeZone);
  return seen ? <>{text} · {seen}</> : text;
}

export function MachineList(
  { rows, loading, stale, onOpen, translate }: {
    rows: readonly MachineRow[];
    loading: boolean;
    stale: boolean;
    onOpen: (row: MachineRow) => void;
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
        <UI.Text variant="muted" role="status">
          {translate("machines.loading" as never)}
        </UI.Text>
        <UI.Stack
          gap="standard"
          role="list"
          aria-label={translate("machines.table" as never)}
          aria-busy="true"
          data-list-state="loading"
        >
          {[0, 1, 2].map((index) => (
            <div key={index} role="listitem">
              <UI.Skeleton shape="row" />
            </div>
          ))}
        </UI.Stack>
      </LoadingArea>
    );
  }
  return (
    <UI.Panel padding="flush" data-list-state={stale ? "stale" : "ready"}>
      <div role="list" aria-label={translate("machines.table" as never)}>
        {rows.map((row) => {
          const badge = machineBadge(row);
          const tone = badge in TONE ? TONE[badge as keyof typeof TONE] : "off";
          return (
            <div key={row.id} role="listitem">
              <UI.SettingsIndexRow
                action={machineRowAction(row) === "fix"
                  ? translate("machines.row.fix" as never)
                  : undefined}
                data-machine-id={row.id}
                description={describe(row, translate, locale, timeZone)}
                href={`/machines/${row.id}`}
                icon={<UI.IconGlyph name="server" size="medium" />}
                onClick={(event) => {
                  if (
                    event.defaultPrevented || event.metaKey || event.ctrlKey ||
                    event.shiftKey || event.button !== 0
                  ) return;
                  event.preventDefault();
                  onOpen(row);
                }}
                summary={translate(`machines.badge.${badge}` as never)}
                title={row.name}
                tone={tone}
              />
            </div>
          );
        })}
      </div>
    </UI.Panel>
  );
}
