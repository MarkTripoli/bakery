import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import { pullRequestsQueryOptions } from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { deliveryLine, type IssueDeliveryView } from "./delivery-line.ts";

function PullReference(
  { taskId, pullRequestId, number }: {
    readonly taskId: string;
    readonly pullRequestId: string | null;
    readonly number: number;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const { translate } = useI18n();
  const pulls = useQuery({
    ...pullRequestsQueryOptions(api, scope, taskId),
    enabled: scope.organizationId !== null,
  });
  const url = pulls.data?.items.find((pull) => pull.id === pullRequestId)?.url;
  if (url === undefined || !url.startsWith("https://")) {
    return <UI.Text>#{number}</UI.Text>;
  }
  return (
    <UI.Link
      href={url}
      variant="quiet"
      target="_blank"
      rel="noreferrer"
      aria-label={translate("issues.work.pullNamed" as never, { number })}
    >
      #{number}
      <span aria-hidden="true">↗</span>
    </UI.Link>
  );
}

export function DeliveryLine(
  { delivery }: { readonly delivery: IssueDeliveryView },
) {
  const navigate = useNavigate();
  const { translate } = useI18n();
  const words = deliveryLine(delivery, translate);
  return (
    <UI.Inline gap="compact" data-testid="issue-delivery-line">
      {delivery.runId === null ? <UI.Text>{words}</UI.Text> : (
        <UI.Link
          href={`/tasks/${delivery.taskId}`}
          variant="quiet"
          onClick={(event) => {
            event.preventDefault();
            void navigate({
              to: "/tasks/$taskId",
              params: { taskId: delivery.taskId },
            });
          }}
        >
          {words}
        </UI.Link>
      )}
      {delivery.pullRequestNumber === null ? null : (
        <PullReference
          taskId={delivery.taskId}
          pullRequestId={delivery.pullRequestId}
          number={delivery.pullRequestNumber}
        />
      )}
    </UI.Inline>
  );
}
