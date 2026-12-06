import { useNavigate } from "@tanstack/react-router";
import * as UI from "@bakery/ui";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { type IssueDeliveryView, pageDeliveryLine } from "./delivery-line.ts";

export function DeliveryLine(
  { delivery }: { readonly delivery: IssueDeliveryView },
) {
  const navigate = useNavigate();
  const { translate } = useI18n();
  const words = pageDeliveryLine(delivery, translate);
  if (words === null) return null;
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
    </UI.Inline>
  );
}
