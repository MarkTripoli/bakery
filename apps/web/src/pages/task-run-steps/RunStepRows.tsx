import { isValidElement, type ReactNode } from "react";
import {
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  ClockIcon,
  CornerDownRightIcon,
  LoaderCircleIcon,
  type LucideIcon,
  MinusIcon,
  OctagonAlertIcon,
  XIcon,
} from "lucide-react";
import type { RunTimelineEvent } from "@bakery/ui";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type RunStepRow = Omit<RunTimelineEvent, "description"> & {
  summary?: ReactNode;
  more?: readonly ReactNode[];
};

type RowStatus = NonNullable<RunTimelineEvent["status"]>;

const STATUS_ICON: Readonly<Record<RowStatus, LucideIcon>> = {
  queued: CircleDashedIcon,
  active: LoaderCircleIcon,
  waiting: ClockIcon,
  failed: XIcon,
  complete: CheckIcon,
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

function RowLine(
  { row, expandable }: Readonly<{ row: RunStepRow; expandable: boolean }>,
) {
  const scope = row.scope ?? "step";
  const status = row.status ?? (scope === "control" ? undefined : "queued");
  const Icon = status === undefined ? CornerDownRightIcon : STATUS_ICON[status];
  return (
    <>
      <Icon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground",
          status === "failed" && "text-destructive",
          status === "active" && "motion-safe:animate-spin",
        )}
      />
      <strong
        data-slot="run-step-title"
        className={cn(
          "min-w-0 shrink-0 truncate font-medium text-foreground max-w-[60%]",
          row.tone === "muted" && "font-normal text-muted-foreground",
        )}
      >
        {row.title}
      </strong>
      <span
        data-slot="run-step-summary"
        className={cn(
          "min-w-0 flex-1 text-muted-foreground",
          expandable &&
            "truncate group-data-[state=open]/step:whitespace-normal",
        )}
      >
        {row.summary}
      </span>
      {row.time
        ? (
          <time
            dateTime={row.time}
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
          >
            {row.timeLabel ?? row.time}
          </time>
        )
        : null}
      {expandable
        ? (
          <ChevronRightIcon
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/step:rotate-90"
          />
        )
        : null}
    </>
  );
}

const ROW =
  "flex min-h-7 w-full items-baseline gap-2 rounded-md px-1 py-1 text-start text-sm pointer-coarse:min-h-11 pointer-coarse:items-center";

const GROUP =
  "flex min-h-7 w-fit cursor-pointer items-center gap-1.5 rounded-md px-1 text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11";

function Row({ row }: Readonly<{ row: RunStepRow }>) {
  const scope = row.scope ?? "step";
  const status = row.status ?? (scope === "control" ? undefined : "queued");
  const more = (row.more ?? []).filter((part) =>
    part !== null && part !== undefined && part !== false
  );
  const expandable = more.length > 0 || Boolean(row.reason);
  return (
    <li
      data-scope={scope}
      data-state={status}
      data-tone={row.tone}
      className="min-w-0"
    >
      {expandable
        ? (
          <Collapsible
            defaultOpen={Boolean(row.reason) ||
              (status !== undefined && OPEN_STATUSES.has(status))}
          >
            <CollapsibleTrigger
              className={cn(
                ROW,
                "group/step cursor-pointer outline-none select-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50",
              )}
            >
              <RowLine row={row} expandable />
            </CollapsibleTrigger>
            <CollapsibleContent
              data-slot="run-step-more"
              className="flex flex-col items-start gap-1.5 pt-1 pb-2 pl-6.5 text-sm text-muted-foreground"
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
            </CollapsibleContent>
          </Collapsible>
        )
        : (
          <div className={ROW}>
            <RowLine row={row} expandable={false} />
          </div>
        )}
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
        <CollapsibleContent>
          <ol
            aria-label={label}
            data-state={connectivity}
            data-ui-component="runTimeline"
            className="flex flex-col"
          >
            {rows.map((row) => <Row key={row.id} row={row} />)}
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
                <CollapsibleContent>
                  <ol
                    aria-label={earlier.label}
                    data-ui-component="runTimeline"
                    className="flex flex-col"
                  >
                    {earlier.rows.map((row) => <Row key={row.id} row={row} />)}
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
