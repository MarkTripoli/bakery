import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useBakeryApi } from "../api/context.tsx";
import {
  runControlCapabilitiesQueryOptions,
  runQueryOptions,
} from "../api/query.ts";
import { RouterLink } from "../app/router-link.tsx";
import { useProtectedScope } from "../app/query-scope-context.tsx";
import { useI18n } from "../i18n/I18nProvider.tsx";
import {
  childEnded,
  type ChildRun,
  childSpendLine,
  childStopped,
  childStoppedLine,
} from "./child-run.ts";
import { LINK_SLOT, withLink } from "./with-link.tsx";

function useRunRead(runId: string) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  return useQuery({
    ...runQueryOptions(api, scope, runId),
    enabled: scope.organizationId !== null,
  });
}

export function ChildRunPart(
  { child, parentRunId }: {
    readonly child: ChildRun;
    readonly parentRunId: string;
  },
) {
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const { translate: t } = useI18n();
  const read = useRunRead(child.id);
  const open = !childEnded(child);
  const capabilities = useQuery({
    ...runControlCapabilitiesQueryOptions(api, scope, child.id),
    enabled: open && scope.organizationId !== null,
  });
  const mayCancel =
    capabilities.data?.actions.some((item) =>
      item.action === "cancel" && item.canRequest
    ) === true;
  const [asking, setAsking] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const spend = childSpendLine(t, child);
  const taskId = read.data?.taskId ?? null;

  const cancel = async () => {
    if (scope.organizationId === null) return;
    setCanceling(true);
    setCancelFailed(false);
    let accepted;
    try {
      const result = await api.controlRun({
        organizationId: scope.organizationId,
        runId: child.id,
        input: { action: "cancel" },
        idempotencyKey: crypto.randomUUID(),
      });
      accepted = result.ok;
    } catch {
      accepted = false;
    }
    setCanceling(false);
    if (!accepted) {
      setCancelFailed(true);
      return;
    }
    setAsking(false);
    await cache.invalidateQueries({
      predicate: ({ queryKey: key }) => {
        const input = key[4];
        return key[0] === "protected" && typeof input === "object" &&
          input !== null && "runId" in input &&
          (input.runId === child.id || input.runId === parentRunId);
      },
    });
  };

  return (
    <div className="flex flex-col gap-2" data-child-run={child.id}>
      <div className="flex flex-wrap items-center gap-2">
        {taskId === null ? null : (
          <RouterLink
            params={{ taskId }}
            to="/tasks/$taskId"
            variant="sentence"
          >
            {t("tasks.run.child.open", { number: child.number })}
          </RouterLink>
        )}
        {open && mayCancel && !asking
          ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setCancelFailed(false);
                setAsking(true);
              }}
              variant="ghost"
            >
              {t("tasks.run.child.cancel")}
            </Button>
          )
          : null}
      </div>
      {spend === undefined
        ? null
        : <p className="text-sm text-muted-foreground">{spend}</p>}
      {asking
        ? (
          <div
            className="flex flex-col gap-2"
            role="group"
            aria-label={t("tasks.run.child.cancel")}
          >
            <p className="text-sm">{t("tasks.run.child.cancelWarning")}</p>
            {cancelFailed
              ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("tasks.run.child.cancelFailed")}
                </p>
              )
              : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={canceling}
                onClick={() => void cancel()}
                variant="destructive"
              >
                {t("tasks.run.child.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={canceling}
                onClick={() => setAsking(false)}
                variant="secondary"
              >
                {t("tasks.run.child.keep")}
              </Button>
            </div>
          </div>
        )
        : null}
    </div>
  );
}

export function ChildStoppedLine({ child }: { readonly child: ChildRun }) {
  const { translate: t } = useI18n();
  const read = useRunRead(child.id);
  if (!childStopped(child) || read.isPending) return null;
  const reason = read.data?.workflowStop?.reason ?? read.data?.blockedReason;
  return (
    <p className="text-sm" data-placement="line">
      {childStoppedLine(t, child.workflowName, reason)}
    </p>
  );
}

export function ParentRunLine(
  { parent }: {
    readonly parent: { readonly id: string; readonly number: number };
  },
) {
  const { translate: t } = useI18n();
  const read = useRunRead(parent.id);
  const taskId = read.data?.taskId ?? null;
  const number = t("tasks.run.child.parentRun", { number: parent.number });
  return (
    <p className="text-sm" data-placement="line" data-parent-run={parent.id}>
      {withLink(
        t("tasks.run.child.parent", { run: LINK_SLOT }),
        taskId === null ? number : (
          <RouterLink
            params={{ taskId }}
            to="/tasks/$taskId"
            variant="sentence"
          >
            {number}
          </RouterLink>
        ),
      )}
    </p>
  );
}
