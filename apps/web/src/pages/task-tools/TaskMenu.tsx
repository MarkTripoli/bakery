import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as UI from "@bakery/ui";
import { useBakeryApi } from "../../api/context.tsx";
import {
  runControlCapabilitiesQueryOptions,
  runQueryOptions,
} from "../../api/query.ts";
import { useProtectedScope } from "../../app/query-scope-context.tsx";
import { useI18n } from "../../i18n/I18nProvider.tsx";
import { downloadPatch, type TaskPatch } from "./useTaskPatch.ts";
import {
  type PlanningOnlyControl,
  PlanningOnlySwitch,
} from "../task-conversation/PlanningOnly.tsx";

type Notice = "idCopied" | "linkCopied" | "copyFailed" | "stopFailed" | null;

export function TaskMenu(
  { onCoordination, patch, planning, reference, runId, taskId }: Readonly<{
    taskId: string;
    reference: string;
    runId: string | null;
    patch: TaskPatch;
    onCoordination: (() => void) | null;
    planning?: PlanningOnlyControl;
  }>,
) {
  const { translate: t } = useI18n();
  const api = useBakeryApi();
  const scope = useProtectedScope();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const run = useQuery({
    ...runQueryOptions(api, scope, runId ?? ""),
    enabled: runId !== null && scope.organizationId !== null,
  });
  const runBelongsToTask = !run.isError && run.data?.taskId === taskId;
  const capabilities = useQuery({
    ...runControlCapabilitiesQueryOptions(api, scope, runId ?? ""),
    enabled: runId !== null && scope.organizationId !== null &&
      runBelongsToTask,
  });
  const canStop =
    capabilities.data?.actions.some((item) =>
      item.action === "cancel" && item.canRequest
    ) === true;
  const copy = async (text: string, done: Notice) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(done);
    } catch {
      setNotice("copyFailed");
    }
  };
  const stop = async () => {
    if (runId === null || scope.organizationId === null) return;
    setStopping(true);
    const result = await api.controlRun({
      organizationId: scope.organizationId,
      runId,
      input: { action: "cancel" },
      idempotencyKey: crypto.randomUUID(),
    });
    setStopping(false);
    setConfirmStop(false);
    if (!result.ok) setNotice("stopFailed");
    void cache.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === "protected" && queryKey[2] === scope.organizationId,
    });
  };
  const items: UI.MenuItem[] = [
    {
      id: "taskId",
      label: t("tasks.menu.copyTaskId", { reference }),
    },
    { id: "link", label: t("tasks.menu.copyLink") },
    {
      id: "patch",
      label: t("tasks.menu.downloadPatch"),
      disabled: patch.state !== "ready",
    },
    ...(onCoordination === null ? [] : [{
      id: "coordination",
      label: t("tasks.conversation.coordination.link"),
    }]),
    ...(canStop ? [{ id: "stop", label: t("tasks.menu.stop") }] : []),
  ];
  const select = (id: string) => {
    setOpen(false);
    if (id === "taskId") void copy(taskId, "idCopied");
    else if (id === "link") {
      void copy(globalThis.location.href, "linkCopied");
    } else if (id === "patch" && patch.state === "ready") downloadPatch(patch);
    else if (id === "stop") setConfirmStop(true);
    else if (id === "coordination") onCoordination?.();
  };
  return (
    <>
      <UI.Popover
        align="end"
        floating
        label={t("tasks.menu.label")}
        open={open}
        onOpenChange={setOpen}
        trigger={<UI.IconGlyph name="menu" />}
        triggerAppearance="toolbar"
        triggerLabel={t("tasks.menu.label")}
        triggerTitle={t("tasks.menu.label")}
        variant="interactive"
        data-ui-region="task-menu"
      >
        <UI.Stack gap="standard">
          <UI.Menu
            aria-label={t("tasks.menu.label")}
            items={items}
            onSelect={select}
          />
          {planning && <PlanningOnlySwitch control={planning} />}
        </UI.Stack>
      </UI.Popover>
      <UI.VisuallyHidden aria-live="polite" as="div" role="status">
        {notice === "idCopied" || notice === "linkCopied"
          ? t(`tasks.menu.${notice}`)
          : null}
      </UI.VisuallyHidden>
      {notice === "copyFailed" || notice === "stopFailed"
        ? (
          <UI.InlineNotice tone="warning">
            {t(`tasks.menu.${notice}`)}
          </UI.InlineNotice>
        )
        : null}
      <UI.AlertDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        state="open"
        variant="destructive"
        title={t("tasks.controls.cancelDialog.title")}
        cancelAction={
          <UI.Button
            variant="secondary"
            onClick={() => setConfirmStop(false)}
          >
            {t("tasks.controls.cancelDialog.keep")}
          </UI.Button>
        }
        confirmAction={
          <UI.Button
            variant="destructive"
            disabled={stopping}
            onClick={() => void stop()}
          >
            {t("tasks.controls.cancelDialog.confirm")}
          </UI.Button>
        }
      >
        <UI.Text>{t("tasks.controls.cancelDialog.body")}</UI.Text>
      </UI.AlertDialog>
    </>
  );
}
