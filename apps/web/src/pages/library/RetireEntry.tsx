import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { useRef, useState } from "react";
import type {
  SeatMemoryEntry,
  SeatMemoryListResponse,
} from "../../api/client.ts";
import { useBakeryApi } from "../../api/context.tsx";
import {
  seatMemoryCountQueryOptions,
  seatMemoryQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { Button } from "@/components/ui/button";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ArtifactNotice } from "../ArtifactPublish.tsx";

const without = (
  page: SeatMemoryListResponse,
  id: string,
): SeatMemoryListResponse => ({
  ...page,
  items: page.items.filter((item) => item.id !== id),
  totalCurrent: page.totalCurrent - 1,
  totalRetired: page.totalRetired + 1,
});

export function RetireEntry(
  { workflowId, seat, entry, onRetired }: {
    readonly workflowId: string;
    readonly seat: string;
    readonly entry: SeatMemoryEntry;
    readonly onRetired: () => void;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const { translate } = useI18n();
  const [asking, setAsking] = useState(false);
  const kept = useRef(false);
  const retire = useMutation({
    mutationKey: ["seatMemory.retire", entry.id],
    mutationFn: async () => {
      const result = await api.retireSeatMemory({
        organizationId: scope.organizationId!,
        workflowId,
        seat,
        entryId: entry.id,
        idempotencyKey: crypto.randomUUID(),
      });
      if (!result.ok) throw result.error;
      return result.data;
    },
    onSuccess: () => {
      const list = seatMemoryQueryOptions(api, scope, workflowId, seat);
      const count = seatMemoryCountQueryOptions(api, scope, workflowId, seat);
      queryClient.setQueryData(list.queryKey, (data) =>
        data && {
          ...data,
          pages: data.pages.map((page) => without(page, entry.id)),
        });
      queryClient.setQueryData(
        count.queryKey,
        (data) => data && without(data, entry.id),
      );
      void queryClient.invalidateQueries({ queryKey: list.queryKey });
      void queryClient.invalidateQueries({ queryKey: count.queryKey });
      onRetired();
    },
  });
  if (!asking) {
    return (
      <div className="flex flex-wrap items-center gap-4">
        <Button
          autoFocus={kept.current}
          type="button"
          variant="ghost"
          onClick={() => setAsking(true)}
        >
          {translate("library.seatMemory.retire")}
        </Button>
      </div>
    );
  }
  return (
    <div
      className="flex flex-col gap-2"
      data-placement="detail"
      data-retire-entry={entry.id}
    >
      <p className="text-sm">{translate("library.seatMemory.retireAsk")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          aria-busy={retire.isPending || undefined}
          disabled={retire.isPending}
          type="button"
          variant="destructive"
          onClick={() => retire.mutate()}
        >
          {retire.isPending
            ? <Loader2Icon aria-hidden="true" className="animate-spin" />
            : null}
          {translate("library.seatMemory.retireConfirm")}
        </Button>
        <Button
          autoFocus
          disabled={retire.isPending}
          type="button"
          variant="outline"
          onClick={() => {
            kept.current = true;
            retire.reset();
            setAsking(false);
          }}
        >
          {translate("library.seatMemory.retireKeep")}
        </Button>
      </div>
      {retire.isError
        ? (
          <ArtifactNotice tone="error">
            {translate("library.seatMemory.retireFailed")}
          </ArtifactNotice>
        )
        : null}
    </div>
  );
}
