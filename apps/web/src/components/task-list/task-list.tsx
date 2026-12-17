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
import { Card } from "@/components/ui/card";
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

const TONE_COLOR: Record<TaskListTone, string> = {
  default: "text-muted-foreground",
  attention: "text-warning",
  danger: "text-destructive",
};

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
      className="grid min-h-14 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-1 px-3.5 py-3 text-foreground no-underline outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
    >
      <Icon
        aria-hidden="true"
        data-status={item.state}
        className={cn(
          "row-span-2 size-5 sm:row-span-1",
          STATE_COLOR[item.state],
        )}
      />
      <span className="grid min-w-0 wrap-anywhere">
        <span className="text-sm font-medium">{item.title}</span>
        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          {item.repository
            ? <span className="font-mono">{item.repository}</span>
            : null}
          {item.repository && item.startedBy
            ? <span aria-hidden="true">·</span>
            : null}
          {item.startedBy ? <span>{item.startedBy}</span> : null}
        </span>
      </span>
      <span className="col-start-2 row-start-2 grid min-w-0 justify-items-start text-start wrap-anywhere sm:col-start-auto sm:row-start-auto sm:justify-items-end sm:text-end">
        <span className={cn("text-sm", TONE_COLOR[item.tone ?? "default"])}>
          {item.status}
        </span>
        <time
          dateTime={item.dateTime}
          className="sr-only text-xs text-muted-foreground sm:not-sr-only"
        >
          {item.time}
        </time>
      </span>
      <ChevronRightIcon
        aria-hidden="true"
        className="col-start-3 row-span-2 row-start-1 size-5 text-muted-foreground sm:col-start-auto sm:row-span-1 rtl:-scale-x-100"
      />
    </a>
  );
}

function TaskListSection(
  { group, onOpen }: {
    group: TaskListGroup;
    onOpen: TaskListProps["onOpen"];
  },
) {
  const headingId = useId();
  const rows = (
    <Card className="gap-0 py-0">
      <ul className="m-0 list-none divide-y p-0">
        {group.items.map((item) => (
          <li key={item.id}>
            <TaskListRow item={item} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </Card>
  );
  if (group.folded) {
    return (
      <Collapsible asChild>
        <section
          aria-labelledby={headingId}
          data-slot="task-list-ended"
          className="group/ended mt-2 flex flex-col gap-2"
        >
          <h2 id={headingId} className="text-sm font-medium text-foreground">
            <CollapsibleTrigger className="flex min-h-8 items-center gap-1.5 rounded-md px-1 outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 text-muted-foreground transition-transform group-data-[state=open]/ended:rotate-90 rtl:group-data-[state=closed]/ended:-scale-x-100"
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
    <section aria-labelledby={headingId} className="mt-2 flex flex-col gap-2">
      <h2
        id={headingId}
        className="px-1 text-sm font-medium text-foreground"
      >
        {group.title} <span className="ms-1">{group.count}</span>
      </h2>
      {rows}
    </section>
  );
}

export function TaskList(
  {
    busy,
    children,
    footer,
    groups = [],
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
      className="flex w-full max-w-4xl min-w-0 flex-col gap-5 pb-10 text-foreground"
    >
      {tabs}
      <h1
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight outline-none"
      >
        {title}
      </h1>
      {toolbar
        ? <div className="flex flex-wrap items-center gap-2.5">{toolbar}</div>
        : null}
      {summary ? <div role="status" className="sr-only">{summary}</div> : null}
      {children}
      {groups.map((group) => (
        <TaskListSection group={group} key={group.id} onOpen={onOpen} />
      ))}
      {footer ? <div className="grid">{footer}</div> : null}
    </div>
  );
}
