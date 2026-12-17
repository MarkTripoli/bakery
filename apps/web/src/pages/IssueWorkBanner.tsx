import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { InlineLink } from "@/components/ui/inline-link";
import { Notice } from "../components/page-layout.tsx";
import { useBakeryApi } from "../api/context.tsx";
import { ticketRequestsQueryOptions } from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { currentRequest, pausedBanner } from "./issues/work-model.ts";

export function IssueWorkBanner(
  { issueId, issueUrl, isAdmin, onStartAgain }: {
    readonly issueId: string;
    readonly issueUrl: string;
    readonly isAdmin: boolean;
    readonly onStartAgain: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const navigate = useNavigate();
  const { translate } = useI18n();
  const requests = useQuery(ticketRequestsQueryOptions(api, scope, issueId));
  const request = currentRequest(requests.data?.items ?? []);
  const banner = request === null ? null : pausedBanner(request);
  if (request === null || banner === null) return null;

  if (banner === "editedAfterSetup") {
    return (
      <Notice
        tone="warning"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <InlineLink
              href={issueUrl}
              target="_blank"
              rel="noreferrer"
            >
              {translate("issues.work.banner.review" as never)}
              <span aria-hidden="true">↗</span>
            </InlineLink>
            <Button
              className="pointer-coarse:h-11"
              variant="outline"
              onClick={onStartAgain}
            >
              {translate("issues.work.banner.startAgain" as never)}
            </Button>
          </div>
        }
      >
        {translate("issues.work.banner.editedAfterSetup" as never)}
      </Notice>
    );
  }
  if (banner === "dependencyUnreadable") {
    return (
      <Notice
        tone="warning"
        action={isAdmin
          ? (
            <Button
              className="pointer-coarse:h-11"
              variant="outline"
              onClick={() =>
                void navigate({ to: "/settings/organization/integrations" })}
            >
              {translate("issues.next.openIntegrations" as never)}
            </Button>
          )
          : undefined}
      >
        {translate("issues.work.banner.dependencyUnreadable" as never)}
      </Notice>
    );
  }
  return (
    <Notice tone="information">
      {banner === "onHold"
        ? translate("issues.work.banner.onHold" as never)
        : request.triggerLabelName === null
        ? translate("issues.work.banner.labelRemovedPlain" as never)
        : translate("issues.work.banner.labelRemoved" as never, {
          label: request.triggerLabelName,
        })}
    </Notice>
  );
}
