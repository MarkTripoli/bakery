import { MutedLine } from "@/components/states";
import type { RunStepListResponse } from "../api/client.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import { LINK_SLOT, withLink } from "./with-link.tsx";

export function SeatMemoryLine(
  { memory }: {
    readonly memory: NonNullable<
      RunStepListResponse["items"][number]["seatMemory"]
    >;
  },
) {
  const { translate } = useI18n();
  const total = memory.given + memory.leftOut;
  const say = (key: string, values: Record<string, string | number>) =>
    translate(`tasks.run.memory.${key}` as never, values as never);
  return (
    <MutedLine data-seat-memory-line>
      {withLink(
        say(memory.leftOut === 0 ? "all" : "some", {
          given: memory.given,
          link: LINK_SLOT,
          total,
        }),
        <RouterLink
          params={{ workflowId: memory.workflowId }}
          search={{ seat: memory.seatKey }}
          to="/library/workflows/$workflowId"
          variant="sentence"
        >
          {say("link", { total })}
        </RouterLink>,
      )}
    </MutedLine>
  );
}
