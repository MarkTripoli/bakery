import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/page-layout";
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
    <Notice
      tone={trouble === "authRequired" ? "error" : "warning"}
      action={admin && trouble === "authRequired"
        ? (
          <Button
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={() =>
              void navigate({ to: "/settings/organization/integrations" })}
          >
            {translate("issues.trouble.reconnect" as never)}
          </Button>
        )
        : undefined}
    >
      {translate(message as never)}
    </Notice>
  );
}

export function IssuesSourcesUnreadBanner(
  { onRetry, retrying }: {
    readonly onRetry: () => void;
    readonly retrying: boolean;
  },
) {
  const { translate } = useI18n();
  return (
    <Notice
      tone="error"
      action={
        <Button
          variant="outline"
          className="pointer-coarse:h-11"
          disabled={retrying}
          onClick={onRetry}
        >
          {translate("issues.retry" as never)}
        </Button>
      }
    >
      {translate("issues.sourcesUnread" as never)}
    </Notice>
  );
}
