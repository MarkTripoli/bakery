import { useNavigate } from "@tanstack/react-router";
import { InlineLink } from "@/components/ui/inline-link";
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
    <div
      className="flex flex-wrap items-center gap-2 text-sm"
      data-testid="issue-delivery-line"
    >
      {delivery.runId === null ? <span>{words}</span> : (
        <InlineLink
          className="font-normal text-foreground no-underline hover:underline"
          href={`/tasks/${delivery.taskId}`}
          onClick={(event) => {
            event.preventDefault();
            void navigate({
              to: "/tasks/$taskId",
              params: { taskId: delivery.taskId },
            });
          }}
        >
          {words}
        </InlineLink>
      )}
    </div>
  );
}
