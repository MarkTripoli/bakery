import type { ReactNode } from "react";
import "../data.css";

export type NotificationListFrameProps = {
  readonly children: ReactNode;
  readonly select?: ReactNode;
  readonly lead: ReactNode;
  readonly selection?: ReactNode;
  readonly selectionLabel: string;
};

export function NotificationListFrame(
  { children, lead, select, selection, selectionLabel }:
    NotificationListFrameProps,
) {
  const selecting = selection !== undefined;
  return (
    <div
      className="ui-notification-frame"
      data-state={selecting ? "selecting" : "default"}
      data-ui-component="notificationListFrame"
      data-variant={select === undefined ? "plain" : "selectable"}
    >
      <div className="ui-notification-frame__head">
        {select === undefined
          ? null
          : <span className="ui-notification-frame__select">{select}</span>}
        {selecting
          ? (
            <div
              aria-label={selectionLabel}
              className="ui-notification-frame__bulk"
              role="toolbar"
            >
              {selection}
            </div>
          )
          : null}
        <div className="ui-notification-frame__lead">{lead}</div>
      </div>
      <div className="ui-notification-frame__body">{children}</div>
      {selecting
        ? (
          <div
            aria-label={selectionLabel}
            className="ui-notification-frame__dock"
            role="toolbar"
          >
            {selection}
          </div>
        )
        : null}
    </div>
  );
}
