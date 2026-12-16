import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { Panel } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { INTEGRATIONS_PATH } from "./format.ts";

export function BackToConnections() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <a
      className="inline-flex min-h-11 items-center gap-1 self-start text-sm font-medium text-primary underline-offset-4 hover:underline"
      href={INTEGRATIONS_PATH}
      onClick={(event) => {
        event.preventDefault();
        void navigate({ to: INTEGRATIONS_PATH });
      }}
    >
      <ChevronLeftIcon aria-hidden="true" className="size-4" />
      {translate("shell.navigation.organizationIntegrations")}
    </a>
  );
}

export function BackToConnectionsButton() {
  const { translate } = useI18n();
  const navigate = useNavigate();
  return (
    <Button
      className="pointer-coarse:h-11"
      onClick={() => void navigate({ to: INTEGRATIONS_PATH })}
      type="button"
      variant="outline"
    >
      {translate("settings.connections.page.back")}
    </Button>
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
    <Panel
      action={help === undefined
        ? undefined
        : <HelpTip label={help.label}>{help.text}</HelpTip>}
      data-testid={testId}
      title={title}
    >
      {children}
    </Panel>
  );
}

export function ConnectionHeaderLine(
  { badge, children }: {
    readonly badge: ReactNode;
    readonly children?: ReactNode;
  },
) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {badge}
      {children === undefined || children === null
        ? null
        : <span className="text-sm text-muted-foreground">{children}</span>}
    </div>
  );
}
