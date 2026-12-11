import type { ReactNode } from "react";
import { Panel } from "../molecules/Panel.tsx";
import { PanelHead } from "../molecules/PanelHead.tsx";
import { PageHeader } from "../organisms/PageHeader.tsx";
import "./sso-settings.css";

export type SsoProviderEntry = {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly status: ReactNode;
  readonly action?: ReactNode;
  readonly onSelect: () => void;
};

export type SsoSettingsProps = {
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly notice?: ReactNode;
  readonly variant?: "list" | "form";
  readonly providers?: readonly SsoProviderEntry[];
  readonly providersTitle?: string;
  readonly providersLabel?: string;
  readonly empty?: ReactNode;
  readonly domainTitle?: string;
  readonly domain?: ReactNode;
  readonly enforcementTitle?: string;
  readonly enforcement?: ReactNode;
  readonly children?: ReactNode;
};

export function SsoSettings(
  {
    title,
    description,
    actions,
    notice,
    variant = "list",
    providers = [],
    providersTitle,
    providersLabel,
    empty,
    domainTitle,
    domain,
    enforcementTitle,
    enforcement,
    children,
  }: SsoSettingsProps,
) {
  return (
    <div
      className="ui-sso-settings"
      data-state="default"
      data-ui-component="ssoSettings"
      data-variant={variant}
    >
      <PageHeader
        actions={actions}
        description={description}
        flush
        heroActions
        title={title}
        variant="list"
      />
      {notice}
      {variant === "form"
        ? (
          <Panel>
            <div className="ui-sso-settings__form">{children}</div>
          </Panel>
        )
        : (
          <>
            {providers.length > 0
              ? (
                <Panel padding="flush">
                  <PanelHead divided title={providersTitle} />
                  <ul
                    aria-label={providersLabel}
                    className="ui-sso-settings__providers"
                  >
                    {providers.map((provider) => (
                      <li
                        className="ui-sso-settings__provider"
                        key={provider.id}
                      >
                        <div className="ui-sso-settings__provider-copy">
                          <button
                            className="ui-sso-settings__provider-name"
                            onClick={provider.onSelect}
                            type="button"
                          >
                            {provider.name}
                          </button>
                          <span>{provider.detail}</span>
                        </div>
                        <div className="ui-sso-settings__provider-end">
                          {provider.status}
                          {provider.action}
                        </div>
                      </li>
                    ))}
                  </ul>
                </Panel>
              )
              : empty
              ? <Panel>{empty}</Panel>
              : null}
            {domain
              ? (
                <Panel>
                  <PanelHead title={domainTitle} />
                  {domain}
                </Panel>
              )
              : null}
            {enforcement
              ? (
                <Panel>
                  <PanelHead title={enforcementTitle} />
                  <div className="ui-sso-settings__enforcement">
                    {enforcement}
                  </div>
                </Panel>
              )
              : null}
            {children}
          </>
        )}
    </div>
  );
}
