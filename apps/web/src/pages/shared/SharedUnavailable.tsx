import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Notice } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/ui/empty";
import type { Translator } from "@bakery/i18n";
import { useBakeryApi } from "../../api/context.tsx";
import {
  invalidateNotificationQueries,
  notificationTargetQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { ShellActiveNavigation } from "../../shell/shell-slots.tsx";
import { SharedLoading } from "./SharedFrame.tsx";
import type { LandingSearch } from "../../notifications/landing.ts";

export type SharedKind = "document" | "conversation";
export type SharedReason = "gone" | "no_longer_shared" | "unknown";

export function sharedKindOf(targetKind: string): SharedKind | null {
  if (targetKind === "conversation_message") return "conversation";
  return targetKind === "comment" || targetKind === "document_version"
    ? "document"
    : null;
}

export function sharedUnavailableCopy(
  translate: Translator,
  kind: SharedKind,
  reason: SharedReason,
  granter: string | null,
): { title: string; description: string } {
  const title = reason === "unknown"
    ? translate("shared.unavailable.unknown.title" as never)
    : translate(
      `shared.${kind}.${
        reason === "gone" ? "gone" : "noLongerShared"
      }.title` as never,
    );
  const description = reason === "gone"
    ? granter === null
      ? translate("shared.unavailable.gone.bodyAnon" as never)
      : translate("shared.unavailable.gone.body" as never, { name: granter })
    : reason === "no_longer_shared"
    ? granter === null
      ? translate("shared.unavailable.noLongerShared.bodyAnon" as never)
      : translate("shared.unavailable.noLongerShared.body" as never, {
        granter,
      })
    : translate("shared.unavailable.unknown.body" as never);
  return { title, description };
}

export function SharedUnavailable(
  { kind, landing }: { kind: SharedKind; landing: LandingSearch },
) {
  const { translate } = useI18n();
  const navigate = useNavigate();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const queryClient = useQueryClient();
  const [marked, setMarked] = useState(false);
  const [markFailed, setMarkFailed] = useState(false);
  const target = useQuery({
    ...notificationTargetQueryOptions(api, scope, landing.n ?? ""),
    enabled: landing.n !== undefined && scope.organizationId !== null,
  });
  if (landing.n !== undefined && target.isPending) return <SharedLoading />;
  const reason: SharedReason = target.data?.reason ?? "unknown";
  const copy = sharedUnavailableCopy(
    translate,
    kind,
    reason,
    target.data?.sharedByName ?? null,
  );
  const canMark = landing.n !== undefined && landing.r !== undefined &&
    scope.organizationId !== null;
  const markRead = async () => {
    if (landing.n === undefined || landing.r === undefined) return;
    if (scope.organizationId === null) return;
    const result = await api.setNotificationRead({
      organizationId: scope.organizationId,
      id: landing.n,
      read: true,
      expectedCasVersion: landing.r,
      idempotencyKey: `read-${landing.n}-${landing.r}-true`,
    });
    if (!result.ok) {
      setMarkFailed(true);
      return;
    }
    setMarkFailed(false);
    setMarked(true);
    await invalidateNotificationQueries(queryClient);
  };
  return (
    <>
      <ShellActiveNavigation id="work" />
      <Empty
        data-testid={`shared-unavailable-${reason}`}
        className="gap-4 p-8 font-sans text-foreground md:p-8"
      >
        <EmptyHeader>
          <h1 className="text-lg font-medium tracking-tight text-foreground">
            {copy.title}
          </h1>
          <EmptyDescription>{copy.description}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              onClick={() =>
                void navigate({ to: "/notifications", search: {} })}
            >
              {translate("shared.backToInbox" as never)}
            </Button>
            {canMark && !marked
              ? (
                <Button variant="outline" onClick={() => void markRead()}>
                  {translate("notifications.row.markRead" as never)}
                </Button>
              )
              : null}
          </div>
          {markFailed
            ? (
              <Notice tone="error" role="alert">
                {translate("notifications.row.saveFailed")}
              </Notice>
            )
            : null}
        </EmptyContent>
      </Empty>
    </>
  );
}
