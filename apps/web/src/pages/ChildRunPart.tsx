import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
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
    let accepted = false;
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
    } finally {
      setCanceling(false);
      setCancelFailed(!accepted);
      setAsking(!accepted);
      await cache.invalidateQueries({
        predicate: ({ queryKey: key }) => {
          const input = key[4];
          return key[0] === "protected" && typeof input === "object" &&
            input !== null && "runId" in input &&
            (input.runId === child.id || input.runId === parentRunId);
        },
      });
    }
  };

  return (
    <UI.Stack gap="tight" data-child-run={child.id}>
      <UI.Inline gap="compact">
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
            <UI.Button
              onClick={() => {
                setCancelFailed(false);
                setAsking(true);
              }}
              variant="quiet"
            >
              {t("tasks.run.child.cancel")}
            </UI.Button>
          )
          : null}
      </UI.Inline>
      {spend === undefined ? null : <UI.Text variant="muted">{spend}</UI.Text>}
      {asking
        ? (
          <UI.Stack
            gap="compact"
            role="group"
            aria-label={t("tasks.run.child.cancel")}
          >
            <UI.Text>{t("tasks.run.child.cancelWarning")}</UI.Text>
            {cancelFailed
              ? (
                <UI.Text role="alert">
                  {t("tasks.run.child.cancelFailed")}
                </UI.Text>
              )
              : null}
            <UI.Inline gap="compact">
              <UI.Button
                disabled={canceling}
                onClick={() => void cancel()}
                variant="destructive"
              >
                {t("tasks.run.child.cancel")}
              </UI.Button>
              <UI.Button
                disabled={canceling}
                onClick={() => setAsking(false)}
                variant="secondary"
              >
                {t("tasks.run.child.keep")}
              </UI.Button>
            </UI.Inline>
          </UI.Stack>
        )
        : null}
    </UI.Stack>
  );
}

export function ChildStoppedLine({ child }: { readonly child: ChildRun }) {
  const { translate: t } = useI18n();
  const read = useRunRead(child.id);
  if (!childStopped(child) || read.isPending) return null;
  const reason = read.data?.workflowStop?.reason ?? read.data?.blockedReason;
  return (
    <UI.Text data-placement="line">
      {childStoppedLine(t, child.workflowName, reason)}
    </UI.Text>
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
    <UI.Text data-placement="line" data-parent-run={parent.id}>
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
    </UI.Text>
  );
}
