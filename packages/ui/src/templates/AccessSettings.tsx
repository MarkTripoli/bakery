import type { ReactNode } from "react";
import "./access-settings.css";

export type AccessSettingsProps = {
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly notice?: ReactNode;
  readonly children?: ReactNode;
};

export function AccessSettings(
  { title, description, actions, notice, children }: AccessSettingsProps,
) {
  return (
    <div
      className="ui-access-settings"
      data-state="default"
      data-variant="default"
      data-ui-component="accessSettings"
    >
      <div className="ui-access-settings__header">
        <div className="ui-access-settings__heading">
          <h1>{title}</h1>
          {description
            ? <p className="ui-access-settings__description">{description}</p>
            : null}
        </div>
        {actions
          ? <div className="ui-access-settings__actions">{actions}</div>
          : null}
      </div>
      {notice}
      {children}
    </div>
  );
}
