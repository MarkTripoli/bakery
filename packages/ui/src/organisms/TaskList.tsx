import {
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useId,
} from "react";
import { IconGlyph, type IconGlyphName } from "../atoms/IconGlyph.tsx";
import { VisuallyHidden } from "../atoms/VisuallyHidden.tsx";
import type { SemanticNativeProps } from "../foundations/semantic-native-props.ts";
import "./task-list.css";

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
  items: readonly TaskListItem[];
}>;

export type TaskListProps =
  & SemanticNativeProps<Omit<HTMLAttributes<HTMLDivElement>, "title">>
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
  };

const GLYPHS: Record<TaskListState, IconGlyphName> = {
  waiting: "half-disc",
  running: "circle-dot",
  queued: "circle-dashed",
  done: "circle-check",
  failed: "circle-alert",
};

function TaskListSection(
  { group, onOpen }: {
    group: TaskListGroup;
    onOpen: TaskListProps["onOpen"];
  },
) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="ui-task-list__group">
      <h2 className="ui-task-list__heading" id={headingId}>
        {group.title} <span className="ui-task-list__count">{group.count}</span>
      </h2>
      <ul className="ui-task-list__rows">
        {group.items.map((item) => (
          <li key={item.id}>
            <a
              className="ui-task-list__row"
              data-tone={item.tone ?? "default"}
              href={item.href}
              onClick={(event) => onOpen?.(event, item)}
            >
              <span
                aria-hidden="true"
                className="ui-task-list__glyph"
                data-status={item.state}
              >
                <IconGlyph name={GLYPHS[item.state]} size="medium" />
              </span>
              <span className="ui-task-list__body">
                <span className="ui-task-list__name">{item.title}</span>
                <span className="ui-task-list__meta">
                  {item.repository
                    ? (
                      <span className="ui-task-list__repository">
                        {item.repository}
                      </span>
                    )
                    : null}
                  {item.repository && item.startedBy
                    ? <span aria-hidden="true">·</span>
                    : null}
                  {item.startedBy ? <span>{item.startedBy}</span> : null}
                </span>
              </span>
              <span className="ui-task-list__side">
                <span className="ui-task-list__status">{item.status}</span>
                <time className="ui-task-list__time" dateTime={item.dateTime}>
                  {item.time}
                </time>
              </span>
              <span aria-hidden="true" className="ui-task-list__chevron">
                <IconGlyph name="chevron-right" size="medium" />
              </span>
            </a>
          </li>
        ))}
      </ul>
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
      className="ui-task-list"
      {...props}
      data-state="default"
      data-ui-component="taskList"
      data-variant="default"
    >
      {tabs}
      <h1 className="ui-task-list__title" tabIndex={-1}>{title}</h1>
      {toolbar ? <div className="ui-task-list__toolbar">{toolbar}</div> : null}
      {summary
        ? <VisuallyHidden role="status">{summary}</VisuallyHidden>
        : null}
      {children}
      {groups.map((group) => (
        <TaskListSection group={group} key={group.id} onOpen={onOpen} />
      ))}
      {footer ? <div className="ui-task-list__footer">{footer}</div> : null}
    </div>
  );
}
