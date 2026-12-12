import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { INTEGRATIONS_PATH } from "./format.ts";

export function BackToConnections() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.Link
      href={INTEGRATIONS_PATH}
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: INTEGRATIONS_PATH });
      }}
      variant="back"
    >
      {translate("shell.navigation.organizationIntegrations")}
    </UI.Link>
  );
}

export function BackToConnectionsButton() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <UI.Button
      onClick={() => void navigate({ to: INTEGRATIONS_PATH })}
      type="button"
      variant="secondary"
    >
      {translate("settings.connections.page.back")}
    </UI.Button>
  );
}

export function ConnectionPanel(
  { children, help, testId, title }: {
    readonly children: ReactNode;
    readonly help?: { readonly label: string; readonly text: string };
    readonly testId?: string;
    readonly title: ReactNode;
  },
) {
  return (
    <UI.Panel data-testid={testId}>
      <UI.PanelHead
        action={help === undefined
          ? undefined
          : <UI.HelpTip label={help.label}>{help.text}</UI.HelpTip>}
        title={title}
      />
      {children}
    </UI.Panel>
  );
}

export function ConnectionHeaderLine(
  { badge, children }: {
    readonly badge: ReactNode;
    readonly children?: ReactNode;
  },
) {
  return (
    <UI.Inline gap="compact">
      {badge}
      {children === undefined || children === null
        ? null
        : <UI.Text variant="muted">{children}</UI.Text>}
    </UI.Inline>
  );
}
