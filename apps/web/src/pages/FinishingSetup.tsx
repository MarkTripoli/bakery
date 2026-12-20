import { useEffect, useState } from "react";
import type { Translator } from "@bakery/i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { IconGlyph } from "@/components/icon-glyph";
import { Panel } from "@/components/page-layout";
import { ToneBadge } from "@/components/tone-badge";
import { Button } from "@/components/ui/button";
import { ArtifactNotice } from "./ArtifactPublish.tsx";
import type {
  BakeryApiClient,
  WorkerEnrollmentListResponse,
} from "../api/client.ts";
import type { ProtectedScope } from "../app/query-scope.ts";
import { workerEnrollmentsListQueryOptions } from "../api/query.ts";
import { installState } from "./machine-wizard.ts";
import { StartupFailureLine } from "./StartupFailureLine.tsx";

type EnrollmentRow = WorkerEnrollmentListResponse["items"][number];

export function FinishingSetup(
  { organizationId, scope, api, translate }: {
    organizationId: string;
    scope: ProtectedScope;
    api: BakeryApiClient;
    translate: Translator;
  },
) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [cursor, setCursor] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [canceledIds, setCanceledIds] = useState<readonly string[]>([]);
  const [canceledNotice, setCanceledNotice] = useState(false);
  const firstOptions = workerEnrollmentsListQueryOptions(api, scope, {
    limit: 100,
  });
  const first = useQuery(firstOptions);
  const continuationOptions = workerEnrollmentsListQueryOptions(api, scope, {
    cursor: cursor ?? undefined,
    limit: 100,
  });
  const continuation = useQuery({
    ...continuationOptions,
    queryKey: [...continuationOptions.queryKey, "continuation"] as const,
    enabled: Boolean(cursor),
  });
  const nextCursor = continuation.data?.nextCursor ?? first.data?.nextCursor;
  useEffect(() => {
    setCursor(null);
  }, [scope.organizationId]);
  useEffect(() => {
    if (nextCursor && nextCursor !== cursor && !continuation.isFetching) {
      setCursor(nextCursor);
    }
  }, [nextCursor, cursor, continuation.isFetching]);

  const now = Date.now();
  const rows = [
    ...(first.data?.items ?? []),
    ...(continuation.data?.items ?? []),
  ].flatMap((row) => {
    if (canceledIds.includes(row.enrollmentId)) return [];
    const state = installState(row, now);
    return state === "waiting" || state === "expired" ? [{ row, state }] : [];
  });
  if (rows.length === 0 && failed === null && !canceledNotice) return null;

  const cancel = async (row: EnrollmentRow) => {
    setFailed(null);
    setCanceledNotice(false);
    const result = await api.workerEnrollments.cancel({
      organizationId,
      id: row.enrollmentId,
      version: row.version,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!result.ok) {
      setFailed(
        result.error.kind === "problem" ? result.error.problem.detail : "",
      );
      return;
    }
    setCanceledIds((ids) => [...ids, row.enrollmentId]);
    setCanceledNotice(true);
    await queryClient.invalidateQueries({
      queryKey: firstOptions.queryKey.slice(0, 4),
    });
  };

  const heading = "px-1 text-base font-semibold text-foreground";
  return (
    <>
      <section
        className="flex flex-col gap-4"
        data-testid="machines-finishing-setup"
      >
        <h2 className={heading}>
          {translate("machines.finishing.title" as never)}
        </h2>
        {failed !== null
          ? (
            <ArtifactNotice tone="error">
              {failed
                ? translate("machines.finishing.errorReason" as never, {
                  reason: failed,
                })
                : translate("machines.finishing.error" as never)}
            </ArtifactNotice>
          )
          : null}
        {canceledNotice
          ? (
            <ArtifactNotice tone="success">
              {translate("machines.finishing.canceled" as never)}
            </ArtifactNotice>
          )
          : null}
        {rows.length > 0 && (
          <Panel>
            <div
              role="list"
              aria-label={translate("machines.finishing.title" as never)}
              className="flex flex-col divide-y"
            >
              {rows.map(({ row, state }) => (
                <div
                  className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0"
                  data-enrollment-id={row.enrollmentId}
                  key={row.enrollmentId}
                  role="listitem"
                >
                  <span className="flex shrink-0 text-muted-foreground">
                    <IconGlyph name="server" size="medium" />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-medium break-words text-foreground">
                      {row.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {translate(
                        (state === "expired"
                          ? "machines.finishing.expired"
                          : "machines.finishing.waiting") as never,
                      )}
                    </span>
                    {row.startupFailure
                      ? (
                        <StartupFailureLine
                          failure={row.startupFailure}
                          testId="machines-finishing-failure"
                          translate={translate}
                        />
                      )
                      : null}
                  </div>
                  <ToneBadge tone={state === "expired" ? "warning" : "neutral"}>
                    {translate(
                      (state === "expired"
                        ? "machines.finishing.badge.expired"
                        : "machines.finishing.badge.waiting") as never,
                    )}
                  </ToneBadge>
                  <div className="flex flex-wrap items-center gap-2 max-sm:basis-full">
                    <Button
                      variant="outline"
                      className="pointer-coarse:h-11"
                      aria-label={translate(
                        "machines.finishing.continueNamed" as never,
                        { name: row.name },
                      )}
                      onClick={() =>
                        void navigate({
                          to: "/machines/new",
                          search: { finish: row.enrollmentId },
                        })}
                    >
                      {translate("machines.finishing.continue" as never)}
                    </Button>
                    <Button
                      variant="ghost"
                      className="text-destructive pointer-coarse:h-11"
                      aria-label={translate(
                        "machines.finishing.cancelNamed" as never,
                        { name: row.name },
                      )}
                      onClick={() => void cancel(row)}
                    >
                      {translate("machines.finishing.cancel" as never)}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Panel>
        )}
      </section>
      <h2 className={heading}>
        {translate("machines.finishing.machines" as never)}
      </h2>
    </>
  );
}
