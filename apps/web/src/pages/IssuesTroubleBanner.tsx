import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../i18n/I18nProvider.tsx";
import type { UnreadableTrouble } from "./issue-state.ts";

export function IssuesTroubleBanner(
  { admin, refreshRefused, subject = "list", trouble }: {
    readonly admin: boolean;
    readonly refreshRefused: boolean;
    readonly subject?: "list" | "issue";
    readonly trouble: UnreadableTrouble;
  },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const message = trouble === "authRequired"
    ? "issues.trouble.authRequired"
    : refreshRefused
    ? "issues.trouble.degradedRefused"
    : subject === "issue"
    ? "issues.trouble.degradedIssue"
    : "issues.trouble.degraded";
  return (
    <UI.AlertBanner
      tone={trouble === "authRequired" ? "error" : "warning"}
      action={admin && trouble === "authRequired"
        ? (
          <UI.Button
            variant="secondary"
            onClick={() =>
              void navigate({ to: "/settings/organization/integrations" })}
          >
            {translate("issues.trouble.reconnect" as never)}
          </UI.Button>
        )
        : undefined}
    >
      {translate(message as never)}
    </UI.AlertBanner>
  );
}
