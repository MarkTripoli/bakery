import { isValidElement, type ReactNode, useEffect, useState } from "react";
import {
  BanIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  ClockIcon,
  CornerDownRightIcon,
  type LucideIcon,
  MinusIcon,
  OctagonAlertIcon,
} from "lucide-react";
import type { RunTimelineEvent } from "@/lib/run-timeline-event";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  ToolCallCard,
  type ToolCallStatus,
} from "@/components/ui/ai-elements-lazy";
import { ENTER } from "@/lib/motion";
import { cn } from "@/lib/utils";

export type RunStepRow = Omit<RunTimelineEvent, "description"> & {
  summary?: ReactNode;
  more?: readonly ReactNode[];
  offersAction?: boolean;
};

type RowStatus = NonNullable<RunTimelineEvent["status"]>;

const CARD_STATUS: Readonly<Partial<Record<RowStatus, ToolCallStatus>>> = {
  active: "running",
  complete: "success",
  failed: "error",
};

const IDLE_ICON: Readonly<Partial<Record<RowStatus, LucideIcon>>> = {
  queued: CircleDashedIcon,
  waiting: ClockIcon,
  canceled: BanIcon,
  skipped: MinusIcon,
  blocked: OctagonAlertIcon,
};

const OPEN_STATUSES: ReadonlySet<RowStatus> = new Set([
  "active",
  "waiting",
  "failed",
  "blocked",
]);

const GROUP =
  "flex min-h-7 w-fit cursor-pointer items-center gap-1.5 rounded-md px-1 text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11";

const FOLD =
  "overflow-hidden data-closed:animate-collapsible-up data-open:animate-collapsible-down motion-reduce:animate-none";

function Row(
  { row, shown }: Readonly<{ row: RunStepRow; shown: Set<string> }>,
) {
  const [entering] = useState(() => !shown.has(row.id));
  useEffect(() => {
    shown.add(row.id);
  }, [shown, row.id]);
  const scope = row.scope ?? "step";
  const status = row.status ?? (scope === "control" ? undefined : "queued");
  const more = (row.more ?? []).filter((part) =>
    part !== null && part !== undefined && part !== false
  );
  const expandable = more.length > 0 || Boolean(row.reason);
  const Idle = status === undefined ? CornerDownRightIcon : IDLE_ICON[status];
  const offersAction = row.offersAction === true;
  return (
    <li
      data-scope={scope}
      data-state={status}
      data-tone={row.tone}
      data-entering={entering || undefined}
      className={cn("min-w-0", entering && ENTER)}
    >
      <ToolCallCard
        key={offersAction ? "offers-action" : "plain"}
        name={row.title}
        summary={row.summary}
        icon={null}
        status={(status && CARD_STATUS[status]) ?? "idle"}
        statusIcon={Idle ? <Idle aria-hidden="true" /> : undefined}
        statusLabel={row.time
          ? <time dateTime={row.time}>{row.timeLabel ?? row.time}</time>
          : null}
        announce={null}
        mono={false}
        wrap
        tone={row.tone}
        collapsible={expandable}
        defaultOpen={Boolean(row.reason) || offersAction ||
          (status !== undefined && OPEN_STATUSES.has(status))}
      >
        <div
          data-slot="run-step-more"
          className="flex flex-col items-start gap-1.5 text-sm text-muted-foreground"
        >
          {more.map((part, position) => (
            <div
              key={isValidElement(part) && part.key !== null
                ? part.key
                : position}
              className="max-w-full min-w-0"
            >
              {part}
            </div>
          ))}
          {row.reason
            ? (
              <div
                data-slot="run-step-reason"
                className="max-w-full min-w-0 text-foreground"
              >
                {row.reason}
              </div>
            )
            : null}
        </div>
      </ToolCallCard>
    </li>
  );
}

export function RunStepRows(
  {
    rows,
    label,
    summary,
    open,
    onOpenChange,
    earlier,
    connectivity,
    connectivityLabel,
    children,
  }: Readonly<{
    rows: readonly RunStepRow[];
    label: string;
    summary: ReactNode;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    earlier?: Readonly<{
      rows: readonly RunStepRow[];
      summary: string;
      label: string;
    }>;
    connectivity?: "unknown" | "offline" | "reconnecting";
    connectivityLabel: ReactNode;
    children?: ReactNode;
  }>,
) {
  const [shown] = useState(() => new Set<string>());
  return (
    <div data-ui-region="run-steps" className="flex flex-col gap-1">
      <div
        aria-atomic="true"
        aria-live="polite"
        data-state={connectivity ?? "online"}
        role="status"
        className="text-xs text-amber-700 empty:hidden dark:text-amber-400"
      >
        {connectivity ? connectivityLabel : null}
      </div>
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger
          data-slot="run-steps-toggle"
          className={cn(GROUP, "group/steps text-sm")}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 transition-transform group-data-[state=open]/steps:rotate-90"
          />
          {summary}
        </CollapsibleTrigger>
        <CollapsibleContent className={FOLD}>
          <ol
            aria-label={label}
            data-state={connectivity}
            data-ui-component="runTimeline"
            className="flex flex-col gap-2 p-0.5"
          >
            {rows.map((row) => <Row key={row.id} row={row} shown={shown} />)}
          </ol>
          {earlier === undefined
            ? null
            : (
              <Collapsible data-testid="run-earlier-steps">
                <CollapsibleTrigger
                  className={cn(GROUP, "group/earlier text-xs")}
                >
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 transition-transform group-data-[state=open]/earlier:rotate-90"
                  />
                  {earlier.summary}
                </CollapsibleTrigger>
                <CollapsibleContent className={FOLD}>
                  <ol
                    aria-label={earlier.label}
                    data-ui-component="runTimeline"
                    className="flex flex-col gap-2 p-0.5"
                  >
                    {earlier.rows.map((row) => (
                      <Row key={row.id} row={row} shown={shown} />
                    ))}
                  </ol>
                </CollapsibleContent>
              </Collapsible>
            )}
          {children}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
