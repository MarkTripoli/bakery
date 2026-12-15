import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "../pages/task-conversation/Notice.tsx";
import { useBakeryApi } from "../api/context.tsx";
import {
  invalidateNotificationQueries,
  notificationTargetQueryOptions,
} from "../api/query.ts";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  sharedKindOf,
  sharedUnavailableCopy,
} from "../pages/shared/SharedUnavailable.tsx";
import { landingDestination } from "./landing.ts";
import { LoadingArea } from "../shell/offline-read.tsx";

type Destination = NonNullable<ReturnType<typeof landingDestination>>;

/**
 * `/notifications?open={id}`: where a row goes. The target is resolved now,
 * against what the reader may open now, and the address is replaced by the
 * place itself so Back returns to the list. A target that is gone, or that the
 * reader can no longer reach, says so here and offers the way back.
 */
export function NotificationOpening(
  { id, revision, onLand, onBack, onMissing }: {
    id: string;
    revision: number | null;
    onLand: (destination: Destination) => void;
    onBack: () => void;
    onMissing: () => void;
  },
) {
  const { translate } = useI18n();
  const client = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [marking, setMarking] = useState<"idle" | "saving" | "done" | "failed">(
    "idle",
  );
  const markRead = async () => {
    if (revision === null || scope.organizationId === null) return;
    setMarking("saving");
    const result = await client.setNotificationRead({
      organizationId: scope.organizationId,
      id,
      read: true,
      expectedCasVersion: revision,
      idempotencyKey: `read-${id}-${revision}-true`,
    });
    if (!result.ok) {
      setMarking("failed");
      return;
    }
    setMarking("done");
    await invalidateNotificationQueries(queryClient);
  };
  const target = useQuery({
    ...notificationTargetQueryOptions(client, scope, id),
    enabled: scope.organizationId !== null,
  });
  const destination = target.data
    ? landingDestination(target.data, { id, revision })
    : null;
  const landed = useRef(false);

  useEffect(() => {
    if (destination === null || landed.current) return;
    landed.current = true;
    onLand(destination);
  }, [destination, onLand]);

  const missing = target.isError && target.error.kind === "problem" &&
    target.error.problem.code === "RESOURCE_NOT_FOUND";
  useEffect(() => {
    if (missing) onMissing();
  }, [missing, onMissing]);

  const gone = !target.isPending && !target.isError && destination === null;
  const sharedKind = target.data === undefined
    ? null
    : sharedKindOf(target.data.targetKind);
  const reason = target.data?.reason ?? null;
  const unavailable = sharedKind !== null && reason !== null
    ? sharedUnavailableCopy(
      translate,
      sharedKind,
      reason,
      target.data?.sharedByName ?? null,
    )
    : {
      title: translate("notifications.unavailable.title"),
      description: translate("notifications.unavailable.sentence"),
    };
  return (
    <div className="flex flex-col gap-6">
      <h1 className="m-0 text-xl font-semibold tracking-tight break-words text-foreground">
        {translate("notifications.title")}
      </h1>
      {target.isError && !missing
        ? (
          <Notice
            tone="error"
            action={
              <Button
                onClick={() => void target.refetch()}
                size="sm"
                variant="ghost"
              >
                {translate("notifications.tryAgain")}
              </Button>
            }
          >
            {translate("notifications.failed")}
          </Notice>
        )
        : gone
        ? (
          <Empty
            className="border"
            data-testid={reason === null
              ? "notification-unavailable"
              : `shared-unavailable-${reason}`}
          >
            <EmptyHeader>
              <EmptyTitle>{unavailable.title}</EmptyTitle>
              <EmptyDescription>{unavailable.description}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row flex-wrap justify-center gap-2">
              <Button onClick={onBack}>
                {translate("notifications.unavailable.back")}
              </Button>
              {revision === null || marking === "done" ? null : (
                <Button
                  aria-busy={marking === "saving" || undefined}
                  disabled={marking === "saving"}
                  onClick={() => void markRead()}
                  variant="outline"
                >
                  {marking === "saving"
                    ? (
                      <LoaderCircleIcon
                        aria-hidden="true"
                        className="animate-spin"
                      />
                    )
                    : null}
                  {translate("notifications.row.markRead")}
                </Button>
              )}
            </EmptyContent>
          </Empty>
        )
        : (
          <LoadingArea page>
            <div
              aria-busy="true"
              aria-label={translate("notifications.loading")}
              className="flex flex-col gap-2"
            >
              {Array.from({ length: 3 }).map((_, index) => (
                <Skeleton className="h-4 w-full" key={index} />
              ))}
            </div>
          </LoadingArea>
        )}
      {gone && marking === "done"
        ? <Notice>{translate("notifications.unavailable.marked")}</Notice>
        : null}
      {gone && marking === "failed"
        ? (
          <Notice tone="error">
            {translate("notifications.row.saveFailed")}
          </Notice>
        )
        : null}
    </div>
  );
}
