import {
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useId,
} from "react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleDotDashedIcon,
} from "lucide-react";
import { Panel, StatusDot, type Tone } from "@/components/ui/panel";
import { PageHero } from "@/components/ui/page-hero";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type TaskListState =
  | "waiting"
  | "running"
  | "queued"
  | "done"
  | "failed";

export type TaskListTone = "default" | "attention" | "danger";

export type TaskListItem = Readonly<{
  id: string;
  href: string;
  title: string;
  repository?: string;
  startedBy?: string;
  status: string;
  state: TaskListState;
  tone?: TaskListTone;
  time: string;
  dateTime: string;
}>;

export type TaskListGroup = Readonly<{
  id: string;
  title: string;
  count: string;
  folded?: boolean;
  items: readonly TaskListItem[];
}>;

export type TaskListProps =
  & Omit<HTMLAttributes<HTMLDivElement>, "title" | "className" | "style">
  & {
    title: ReactNode;
    lead?: ReactNode;
    actions?: ReactNode;
    tabs?: ReactNode;
    toolbar?: ReactNode;
    busy?: boolean;
    summary?: string;
    groups?: readonly TaskListGroup[];
    onOpen?: (
      event: MouseEvent<HTMLAnchorElement>,
      item: TaskListItem,
    ) => void;
    children?: ReactNode;
    footer?: ReactNode;
    "data-testid"?: string;
  };

const STATE_ICON = {
  waiting: CircleDotDashedIcon,
  running: CircleDotIcon,
  queued: CircleDashedIcon,
  done: CircleCheckIcon,
  failed: CircleAlertIcon,
} as const;

const STATE_COLOR: Record<TaskListState, string> = {
  waiting: "text-warning",
  running: "text-foreground",
  queued: "text-muted-foreground",
  done: "text-success",
  failed: "text-destructive",
};

const STATE_TONE: Record<TaskListState, Tone | null> = {
  waiting: "warning",
  running: "neutral",
  queued: null,
  done: "success",
  failed: "danger",
};

const TONE_OF: Record<TaskListTone, Tone> = {
  default: "neutral",
  attention: "warning",
  danger: "danger",
};

function RowStatus({ item }: { readonly item: TaskListItem }) {
  const tone = item.tone && item.tone !== "default"
    ? TONE_OF[item.tone]
    : STATE_TONE[item.state];
  return tone === null
    ? <span className="text-subtle">{item.status}</span>
    : (
      <StatusDot tone={tone === "neutral" ? "info" : tone}>
        <span className={tone === "neutral" ? "text-foreground" : undefined}>
          {item.status}
        </span>
      </StatusDot>
    );
}

export function TaskStateIcon(
  { state }: { readonly state: TaskListState },
) {
  const Icon = STATE_ICON[state];
  return (
    <Icon
      aria-hidden="true"
      data-status={state}
      className={cn("size-4", STATE_COLOR[state])}
    />
  );
}

function TaskListRow(
  { item, onOpen }: {
    item: TaskListItem;
    onOpen: TaskListProps["onOpen"];
  },
) {
  const Icon = STATE_ICON[item.state];
  return (
    <a
      data-slot="task-list-row"
      data-tone={item.tone ?? "default"}
      href={item.href}
      onClick={(event) => onOpen?.(event, item)}
      className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1.5 rounded-md px-3 py-3 text-foreground no-underline outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:grid-cols-[auto_minmax(0,1fr)_minmax(9rem,13rem)_auto]"
    >
      <Icon
        aria-hidden="true"
        data-status={item.state}
        className={cn(
          "row-span-2 size-4.5 sm:row-span-1",
          STATE_COLOR[item.state],
        )}
      />
      <span className="grid min-w-0 gap-0.5 wrap-anywhere">
        <span className="text-sm font-medium">{item.title}</span>
        <span className="flex flex-wrap gap-x-2 text-xs text-faint">
          {item.repository
            ? <span className="font-mono">{item.repository}</span>
            : null}
          {item.repository && item.startedBy
            ? <span aria-hidden="true">·</span>
            : null}
          {item.startedBy ? <span>{item.startedBy}</span> : null}
        </span>
      </span>
      <span className="col-start-2 row-start-2 grid min-w-0 justify-items-start gap-0.5 text-start text-sm wrap-anywhere sm:col-start-auto sm:row-start-auto">
        <RowStatus item={item} />
        <time
          dateTime={item.dateTime}
          className="sr-only text-xs text-faint sm:not-sr-only sm:ps-4"
        >
          {item.time}
        </time>
      </span>
      <ChevronRightIcon
        aria-hidden="true"
        className="col-start-3 row-span-2 row-start-1 size-4.5 text-faint sm:col-start-auto sm:row-span-1 rtl:-scale-x-100"
      />
    </a>
  );
}

const BAND =
  "flex min-h-9 items-center border-y border-line bg-raised/40 px-3 text-xs font-medium text-subtle first:border-t-0";

function TaskListSection(
  { group, onOpen }: {
    group: TaskListGroup;
    onOpen: TaskListProps["onOpen"];
  },
) {
  const headingId = useId();
  const rows = (
    <ul className="m-0 flex list-none flex-col p-1.5">
      {group.items.map((item) => (
        <li key={item.id}>
          <TaskListRow item={item} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
  if (group.folded) {
    return (
      <Collapsible asChild>
        <section
          aria-labelledby={headingId}
          data-slot="task-list-ended"
          className="group/ended flex flex-col"
        >
          <h2 id={headingId} className={BAND}>
            <CollapsibleTrigger className="-mx-1 flex min-h-8 items-center gap-1.5 rounded-sm px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 transition-transform group-data-[state=open]/ended:rotate-90 rtl:group-data-[state=closed]/ended:-scale-x-100"
              />
              {group.title} ({group.count})
            </CollapsibleTrigger>
          </h2>
          <CollapsibleContent>{rows}</CollapsibleContent>
        </section>
      </Collapsible>
    );
  }
  return (
    <section aria-labelledby={headingId} className="flex flex-col">
      <h2 id={headingId} className={BAND}>
        {group.title} <span className="ms-2 text-faint">{group.count}</span>
      </h2>
      {rows}
    </section>
  );
}

export function TaskList(
  {
    actions,
    busy,
    children,
    footer,
    groups = [],
    lead,
    onOpen,
    summary,
    tabs,
    title,
    toolbar,
    ...props
  }: TaskListProps,
) {
  return (
    <div
      aria-busy={busy || undefined}
      {...props}
      data-slot="task-list"
      data-ui-component="taskList"
      className="flex w-full min-w-0 flex-col gap-6 pb-10 text-foreground"
    >
      {tabs}
      <PageHero actions={actions} lead={lead} title={title} titleFocus />
      {toolbar
        ? (
          <div
            className="flex flex-wrap items-center gap-2.5"
            data-slot="task-list-toolbar"
          >
            {toolbar}
          </div>
        )
        : null}
      {summary ? <div role="status" className="sr-only">{summary}</div> : null}
      {children}
      {groups.length === 0 ? null : (
        <Panel>
          <div className="flex flex-col overflow-hidden rounded-lg">
            {groups.map((group) => (
              <TaskListSection group={group} key={group.id} onOpen={onOpen} />
            ))}
          </div>
        </Panel>
      )}
      {footer ? <div className="grid">{footer}</div> : null}
    </div>
  );
}
